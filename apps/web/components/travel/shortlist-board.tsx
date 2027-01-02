"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import {
  confirmBlocker,
  initialShortlistActionState,
  MAX_SELECTED,
  MIN_SELECTED,
} from "../../lib/shortlist";
import type { ShortlistActionState, ShortlistStep } from "../../lib/shortlist";
import { PLANNING_TIMEOUT_SECONDS } from "../../lib/constants";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { SubmitButton } from "../ui/submit-button";
import { PlaceImage } from "./place-image";

type Action = (
  state: ShortlistActionState,
  formData: FormData,
) => Promise<ShortlistActionState>;

/** One candidate, already joined with its place and participant names. */
export interface ShortlistRow {
  readonly candidateId: string;
  readonly selected: boolean;
  readonly pinned: boolean;
  readonly name: string;
  readonly category: string;
  readonly categoryLabel: string;
  readonly location: string | null;
  readonly opinions: readonly {
    readonly alias: string;
    readonly name: string;
    readonly score: number;
    readonly reason: string;
  }[];
}

/**
 * The shortlist and the one next step its state allows.
 *
 * Every change is a request of its own, so what is on screen is always what
 * the backend stored, and a conflict can never overwrite another tab's choice.
 */
export function ShortlistBoard({
  runId,
  etag,
  step,
  rows,
  changeAction,
  confirmAction,
  scheduleAction,
}: {
  runId: string;
  etag: string;
  step: ShortlistStep;
  rows: readonly ShortlistRow[];
  changeAction: Action;
  confirmAction: Action;
  scheduleAction: Action;
}) {
  const [change, changeForm, changing] = useActionState(
    changeAction,
    initialShortlistActionState,
  );
  const [confirmation, confirmForm, confirming] = useActionState(
    confirmAction,
    initialShortlistActionState,
  );
  const count = rows.filter((row) => row.selected).length;
  const blocker = confirmBlocker(count);
  const editable = step === "choose";
  const busy = changing || confirming;

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm" aria-live="polite">
        Đang giữ <strong>{count}</strong> / {rows.length} địa điểm
        {editable && ` (cần từ ${MIN_SELECTED} đến ${MAX_SELECTED})`}
      </p>

      <Feedback state={change} />

      <ol className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.candidateId}>
            <Card className={row.selected ? undefined : "opacity-70"}>
              <div className="flex gap-4">
                <PlaceImage
                  category={row.category}
                  name={row.name}
                  size="thumb"
                />
                <div className="min-w-0 flex-1">
                  <h2 className="flex flex-wrap items-center gap-2 font-medium">
                    <span className="break-words">{row.name}</span>
                    {row.categoryLabel !== "" && (
                      <Badge>{row.categoryLabel}</Badge>
                    )}
                    {row.pinned && <Badge tone="accent">Đã ghim</Badge>}
                    {!row.selected && <Badge tone="warning">Đã bỏ</Badge>}
                  </h2>
                  {row.location !== null && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {row.location}
                    </p>
                  )}
                  <ul className="mt-3 flex flex-col gap-1.5 text-sm">
                    {row.opinions.map((opinion) => (
                      <li key={opinion.alias}>
                        <strong>
                          {opinion.name}: {opinion.score}/10
                        </strong>{" "}
                        <span className="text-muted-foreground">
                          {opinion.reason}
                        </span>
                      </li>
                    ))}
                  </ul>

                  {editable && (
                    <form
                      action={changeForm}
                      className="mt-3 flex flex-wrap gap-2"
                    >
                      <input type="hidden" name="runId" value={runId} />
                      <input type="hidden" name="etag" value={etag} />
                      <input
                        type="hidden"
                        name="candidateId"
                        value={row.candidateId}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        name="action"
                        value={row.selected ? "remove" : "restore"}
                        disabled={busy}
                        aria-label={`${row.selected ? "Bỏ" : "Khôi phục"} ${row.name}`}
                      >
                        {row.selected ? "Bỏ" : "Khôi phục"}
                      </Button>
                      {!row.pinned && (
                        <Button
                          type="submit"
                          size="sm"
                          variant="ghost"
                          name="action"
                          value="pin"
                          disabled={busy}
                          aria-label={`Ghim ${row.name}`}
                        >
                          Ghim
                        </Button>
                      )}
                    </form>
                  )}
                </div>
              </div>
            </Card>
          </li>
        ))}
      </ol>

      {editable && (
        <form
          action={confirmForm}
          className="flex flex-col gap-3 border-t border-border/70 pt-4"
        >
          <input type="hidden" name="runId" value={runId} />
          <input type="hidden" name="etag" value={etag} />
          <Feedback state={confirmation} />
          {blocker !== null && <Alert tone="warning">{blocker}</Alert>}
          <SubmitButton
            className="self-start"
            disabled={busy || blocker !== null}
            pendingLabel="Đang xác nhận…"
          >
            Xác nhận {count} địa điểm
          </SubmitButton>
          <p className="text-xs text-muted-foreground">
            Sau khi xác nhận, danh sách không sửa được nữa. Ghim là ghi lại địa
            điểm bạn ưu tiên, không bảo đảm địa điểm đó có trong lịch trình.
          </p>
        </form>
      )}

      {(step === "schedule" ||
        step === "retry-schedule" ||
        step === "generating") && (
        <ScheduleStep runId={runId} step={step} action={scheduleAction} />
      )}
    </div>
  );
}

function ScheduleStep({
  runId,
  step,
  action,
}: {
  runId: string;
  step: "schedule" | "retry-schedule" | "generating";
  action: Action;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialShortlistActionState,
  );

  return (
    <form
      action={formAction}
      className="flex flex-col gap-3 border-t border-border/70 pt-4"
    >
      <input type="hidden" name="runId" value={runId} />
      {!pending && <Feedback state={state} />}
      {!pending && step === "retry-schedule" && (
        <Alert tone="warning" title="Lần tạo lịch trình trước chưa thành công">
          Danh sách đã xác nhận vẫn được giữ. Bạn có thể thử lại; nếu vẫn không
          được thì yêu cầu này có thể đã hết giới hạn xử lý, hãy tạo yêu cầu
          mới.
        </Alert>
      )}
      {!pending && step === "generating" && (
        <Alert tone="info" title="Lịch trình đang được tạo">
          Chờ một lát rồi bấm kiểm tra. Nếu lần trước bị gián đoạn, nút này sẽ
          tiếp tục đúng yêu cầu đó, không tạo lịch trình thứ hai.
        </Alert>
      )}
      <SubmitButton className="self-start" pendingLabel="Đang tạo lịch trình…">
        {step === "schedule"
          ? "Tạo lịch trình"
          : step === "generating"
            ? "Kiểm tra hoặc tiếp tục"
            : "Thử lại"}
      </SubmitButton>
      {pending && (
        <p role="status" className="text-xs text-muted-foreground">
          Việc này có thể mất tới khoảng {PLANNING_TIMEOUT_SECONDS} giây. Bạn
          không cần tải lại trang.
        </p>
      )}
    </form>
  );
}

function Feedback({ state }: { state: ShortlistActionState }) {
  const router = useRouter();
  const [reloading, startReload] = useTransition();
  // The answer the user already reloaded for. Every action returns a new
  // object, so a later error is shown even when its text is the same.
  const [dismissed, setDismissed] = useState<ShortlistActionState | null>(null);

  if (state.error === null || state === dismissed) {
    return null;
  }

  return (
    <Alert tone={state.uncertain ? "warning" : "error"}>
      <p>{state.error}</p>
      {state.requiresReload && (
        <Button
          size="sm"
          variant="secondary"
          className="mt-2"
          disabled={reloading}
          onClick={() =>
            // One transition, so the message leaves with the stale rows.
            startReload(() => {
              router.refresh();
              setDismissed(state);
            })
          }
        >
          Tải trạng thái mới nhất
        </Button>
      )}
    </Alert>
  );
}
