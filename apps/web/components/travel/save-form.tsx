"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import { formatVnd } from "../../lib/format";
import { scheduleFromForm } from "../../lib/schedule-view";
import {
  initialSaveState,
  isRetryable,
  isSaved,
  violationMessage,
} from "../../lib/save-state";
import type { SaveState } from "../../lib/save-state";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/**
 * One save intent: the form content it belongs to, and its key.
 *
 * The key is minted here, in the browser, and never in the server action: a
 * retry of the same request must carry the same key, or the backend would see
 * a second logical Save. The signature is the submitted schedule itself, so
 * pressing Save again after an error reuses the key, while editing the
 * schedule starts a new intent with a new key. That matters because the
 * backend fingerprints a request by its path and `If-Match`: an edit creates a
 * new revision and therefore a new ETag, and the old key would be answered
 * with `409 IDEMPOTENCY_KEY_REUSED` instead of the saved publication.
 */
interface SaveIntent {
  readonly signature: string;
  readonly key: string;
}

/**
 * The review form.
 *
 * The submit is handled in the browser (`preventDefault`) rather than by the
 * form's `action`, for two reasons: the Idempotency-Key must be decided from
 * the exact content being sent, which is only known at submit time; and React
 * resets a form after a form action, which would throw away the times the user
 * edited exactly when an error asks them to look at them again.
 */
export function SaveForm({
  action,
  planId,
  etag,
  groupId,
  stopCount,
  canSave,
  blockers,
  caution,
  notices,
  children,
}: {
  action: (state: SaveState, formData: FormData) => Promise<SaveState>;
  planId: string;
  etag: string;
  groupId: string;
  stopCount: number;
  /** Stage 5 prerequisites: when false, Save is not offered. */
  canSave: boolean;
  blockers: readonly string[];
  caution: string | null;
  /** What Save will not be able to check; it does not block Save. */
  notices: readonly string[];
  children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, initialSaveState);
  const [intent, setIntent] = useState<SaveIntent | null>(null);
  /**
   * Whether the user has opened the latest revision after a conflict.
   *
   * A conflict blocks retrying, because the rows on screen may not be the
   * stored ones any more. Reloading lifts the block explicitly, so a second
   * attempt is a decision the user made after seeing the new draft.
   */
  const [reloaded, setReloaded] = useState(false);
  const router = useRouter();

  /**
   * Re-reads the draft from the server and starts a new intent.
   *
   * The refreshed page brings the latest ETag, and the next press starts a new
   * save intent with a new key, since it may save a different revision.
   */
  const reload = () => {
    setIntent(null);
    setReloaded(true);
    router.refresh();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending || isSaved(state)) {
      return;
    }

    setReloaded(false);

    const data = new FormData(event.currentTarget);
    const signature = JSON.stringify(scheduleFromForm(data));
    const key =
      intent !== null && intent.signature === signature
        ? intent.key
        : createKey();

    setIntent({ signature, key });
    data.set("idempotencyKey", key);

    // A function from `useActionState` called by hand must run inside a
    // transition, or `pending` never updates.
    startTransition(() => {
      formAction(data);
    });
  };

  const saved = isSaved(state);
  const retryBlocked = state.requiresReload && !reloaded;

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="etag" value={state.etag ?? etag} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="stopCount" value={stopCount} />

      {saved && <SavedPanel state={state} />}

      {/* A published plan stays readable, but no field of it is editable. */}
      <fieldset disabled={saved} className="flex flex-col gap-2">
        {children}
      </fieldset>

      {!saved && !canSave && (
        <Alert tone="warning" title="Chưa lưu được">
          <ul className="ml-4 list-disc">
            {blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </Alert>
      )}

      {!saved && canSave && caution !== null && (
        <Alert tone="warning" title="Chi phí chưa xác định">
          {caution}
        </Alert>
      )}

      {!saved && <WeatherNotice notices={notices} />}

      {!saved && <Feedback state={state} onReload={reload} />}

      {!saved && (
        <div className="mt-1 flex flex-wrap items-center gap-3 border-t border-border/70 pt-4">
          <Button
            type="submit"
            disabled={pending || !canSave || retryBlocked}
            aria-busy={pending}
          >
            {pending && <Spinner />}
            {pending
              ? "Đang lưu…"
              : isRetryable(state)
                ? "Lưu lại (cùng mã chống gửi trùng)"
                : "Lưu và chia sẻ cho nhóm"}
          </Button>
          <ReadyBadge
            pending={pending}
            canSave={canSave}
            state={state}
            retryBlocked={retryBlocked}
          />
          {intent !== null && !retryBlocked && (
            <p className="text-xs text-muted-foreground">
              Lần gửi này giữ nguyên mã chống gửi trùng, nên backend không tạo
              thêm bản chia sẻ nếu lần trước đã thành công.
            </p>
          )}
        </div>
      )}

      {!saved && (
        <p className="text-xs text-muted-foreground">
          Bấm Lưu là chia sẻ lịch trình này cho nhóm. Bản nháp hiện tại vẫn giữ
          nguyên cho tới khi lưu thành công.
        </p>
      )}
    </form>
  );
}

/**
 * The one-word answer to "what will pressing Save do now?".
 *
 * It is derived from the same values the button uses, so it never promises a
 * save the button would refuse. The uncertain case is deliberately not a
 * warning colour: the request may well have succeeded, and the safe action is
 * the same retry.
 */
function ReadyBadge({
  pending,
  canSave,
  state,
  retryBlocked,
}: {
  pending: boolean;
  canSave: boolean;
  state: SaveState;
  retryBlocked: boolean;
}) {
  if (pending) {
    return <Badge tone="neutral">đang lưu</Badge>;
  }

  if (retryBlocked) {
    return <Badge tone="warning">cần tải lại bản nháp</Badge>;
  }

  if (!canSave) {
    return <Badge tone="warning">chưa lưu được</Badge>;
  }

  if (state.kind === "uncertain") {
    return <Badge tone="accent">chưa rõ kết quả</Badge>;
  }

  if (state.kind === "failed") {
    return <Badge tone="danger">lần trước chưa lưu được</Badge>;
  }

  return <Badge tone="success">sẵn sàng lưu</Badge>;
}

function WeatherNotice({ notices }: { notices: readonly string[] }) {
  if (notices.length === 0) {
    return null;
  }

  return (
    <Alert tone="warning" title="Chưa kiểm tra được thời tiết">
      <ul className="ml-4 list-disc">
        {notices.map((notice) => (
          <li key={notice}>{notice}</li>
        ))}
      </ul>
    </Alert>
  );
}

/** What the backend actually confirmed, told apart per outcome. */
function SavedPanel({ state }: { state: SaveState }) {
  const saved = state.kind === "created";

  return (
    <div role="status" className="flex flex-col gap-3">
      <Alert
        tone="success"
        title={
          saved
            ? "Đã chia sẻ lịch trình"
            : state.kind === "replayed"
              ? "Đã xác nhận lần lưu trước"
              : "Lịch trình đã được chia sẻ từ trước"
        }
      >
        <p>{state.message}</p>
        {state.publicationId !== null && (
          <p className="mt-1 text-xs">
            Mã bản chia sẻ: <code>{state.publicationId}</code>
          </p>
        )}
      </Alert>

      <WeatherNotice notices={state.warnings} />

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {state.groupId !== null && (
          <Link href={`/groups/${state.groupId}`} className="underline">
            Mở nhóm để xem lịch trình đã chia sẻ
          </Link>
        )}
        <Link href="/plan" className="underline">
          Tạo lịch trình khác
        </Link>
      </p>
    </div>
  );
}

/**
 * The outcome of the last attempt.
 *
 * Nothing here is optimistic: a failure is never drawn as a success, and an
 * unknown outcome is drawn as unknown, with the one action that is safe,
 * which is to send the same request again.
 */
function Feedback({
  state,
  onReload,
}: {
  state: SaveState;
  onReload: () => void;
}) {
  if (state.kind === "idle" || state.message === null) {
    return null;
  }

  return (
    <Alert
      tone={
        state.kind === "failed"
          ? "error"
          : state.kind === "uncertain"
            ? "warning"
            : "success"
      }
      title={
        state.kind === "failed"
          ? "Lưu chưa thành công"
          : state.kind === "uncertain"
            ? "Chưa rõ kết quả lần lưu này"
            : undefined
      }
    >
      <p>{state.message}</p>

      {state.retryAfter !== null && (
        <p className="mt-1 text-xs">
          Backend đề nghị chờ {state.retryAfter} giây trước khi thử lại.
        </p>
      )}

      {state.violations.length > 0 && (
        <ul className="mt-2 ml-4 list-disc">
          {state.violations.map((violation) => (
            <li key={`${violation.code}-${violation.path}`}>
              {violationMessage(violation)}
              {violation.path !== "" && (
                <span className="ml-1 text-xs opacity-80">
                  ({violation.path})
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {state.cost !== null && <CostDetail cost={state.cost} />}

      {state.requiresReload && (
        <div className="mt-2">
          <Button variant="secondary" size="sm" onClick={onReload}>
            Tải bản nháp mới nhất
          </Button>
          <p className="mt-1 text-xs">
            Xem lại lịch trình mới nhất rồi hãy bấm Lưu: lần lưu này sẽ bắt đầu
            một yêu cầu mới.
          </p>
        </div>
      )}
    </Alert>
  );
}

/** The backend's cost extension of a rejected Save, when it sent one. */
function CostDetail({ cost }: { cost: Record<string, unknown> }) {
  const rows: { label: string; value: string }[] = [];
  const groupTotal = amount(cost.groupTotal);
  const groupBudget = amount(cost.groupBudget);
  const memberCap = amount(cost.lowestMemberSpendingCap);

  if (groupTotal !== null) {
    rows.push({ label: "Tổng chi phí", value: formatVnd(groupTotal) });
  }

  if (groupBudget !== null) {
    rows.push({ label: "Ngân sách nhóm", value: formatVnd(groupBudget) });
  }

  if (memberCap !== null) {
    rows.push({ label: "Mức chi thấp nhất", value: formatVnd(memberCap) });
  }

  if (rows.length === 0) {
    return null;
  }

  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="opacity-80">{row.label}</dt>
          <dd className="tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A random key for one save intent.
 *
 * `randomUUID` is only available in a secure context; the fallback keeps local
 * plain-HTTP development working with the same 128 bits of randomness. The key
 * is not a secret: it identifies the request, and the token never leaves the
 * http-only cookie.
 */
function createKey(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
