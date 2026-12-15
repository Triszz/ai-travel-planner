"use client";

import { useActionState, useState } from "react";

import { Alert } from "../ui/alert";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { SubmitButton } from "../ui/submit-button";
import {
  initialCapFormState,
  initialInviteFormState,
  validateCap,
} from "../../lib/group-form";
import type { CapFormState, InviteFormState } from "../../lib/group-form";

/**
 * The caller's own spending cap.
 *
 * The form sends the group and the caller's own user id, both of which the
 * page already knows. That is not a permission: the API accepts the target
 * only when it equals the session user, so this control can never change
 * another member's cap, owner or not.
 */
export function CapForm({
  action,
  groupId,
  userId,
  currentCap,
}: {
  action: (state: CapFormState, formData: FormData) => Promise<CapFormState>;
  groupId: string;
  userId: string;
  currentCap: number | null;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialCapFormState(currentCap === null ? "" : String(currentCap)),
  );
  const [value, setValue] = useState(
    currentCap === null ? "" : String(currentCap),
  );
  // An empty field is valid: it clears the cap. Only a malformed value blocks.
  const clientProblem = validateCap(value);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="userId" value={userId} />

      {state.error !== null && <Alert tone="error">{state.error}</Alert>}
      {state.message !== null && <Alert tone="success">{state.message}</Alert>}

      <Field
        label="Mức chi của bạn (VND)"
        hint="Để trống để xoá mức chi. Đây là mức riêng của bạn; nhóm nào cũng có ngân sách tổng riêng."
        error={clientProblem ?? state.fieldError ?? undefined}
      >
        <Input
          name="spendingCapVnd"
          inputMode="numeric"
          pattern="[0-9]*"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={currentCap === null ? "chưa đặt" : String(currentCap)}
          aria-invalid={clientProblem !== null}
        />
      </Field>

      <div>
        <SubmitButton
          pendingLabel="Đang lưu…"
          disabled={pending || clientProblem !== null}
        >
          Lưu mức chi của tôi
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * Creating an invite.
 *
 * The token is returned in the action's state and shown here once, with a copy
 * button. It is deliberately not put in a URL: a link in the address bar ends
 * up in history, logs and bug reports.
 */
export function InvitePanel({
  action,
  groupId,
}: {
  action: (
    state: InviteFormState,
    formData: FormData,
  ) => Promise<InviteFormState>;
  groupId: string;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialInviteFormState,
  );
  const [copied, setCopied] = useState<"idle" | "ok" | "failed">("idle");

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {state.status === "failed" && <Alert tone="error">{state.error}</Alert>}

      {state.status === "created" && state.token !== undefined && (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted/60 px-4 py-3">
          <p className="text-sm font-medium">Link mời</p>
          <code className="block overflow-x-auto text-xs break-all whitespace-pre-wrap">
            {state.token}
          </code>
          <p className="text-xs text-muted-foreground">
            Mã này chỉ hiện một lần. Ai có nó đều tham gia được nhóm, nên chỉ
            gửi cho người bạn tin.
            {state.expiresAt !== undefined && (
              <>
                {" "}
                Hết hạn:{" "}
                <time dateTime={state.expiresAt}>
                  {new Date(state.expiresAt).toLocaleString("vi-VN")}
                </time>
                .
              </>
            )}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => copy(state.token!)}
              className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium hover:bg-surface-muted"
            >
              Sao chép mã mời
            </button>
            {copied === "ok" && (
              <span role="status" className="text-xs text-success">
                Đã sao chép.
              </span>
            )}
            {copied === "failed" && (
              <span role="status" className="text-xs text-danger">
                Không sao chép được: hãy bôi đen mã và chép tay.
              </span>
            )}
          </div>
        </div>
      )}

      <form action={formAction}>
        <input type="hidden" name="groupId" value={groupId} />
        <SubmitButton
          variant="secondary"
          pendingLabel="Đang tạo link mời…"
          disabled={pending}
        >
          Tạo link mời thành viên
        </SubmitButton>
      </form>
    </div>
  );
}
