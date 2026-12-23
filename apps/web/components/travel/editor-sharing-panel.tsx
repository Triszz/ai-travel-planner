"use client";

import { useActionState, useState } from "react";

import {
  eligibleEditors,
  initialSharingFormState,
} from "../../lib/plan-editors";
import type { SharingFormState, SharingMember } from "../../lib/plan-editors";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Card } from "../ui/card";

interface EditorView {
  readonly userId: string;
  readonly displayName: string;
  readonly status: string;
}

/**
 * The owner's sharing panel for one draft.
 *
 * It never decides authorization: it only offers active members of the plan's
 * own group and shows what the API returned. Every grant and revoke is checked
 * again by the API from the session token, so a stale panel cannot keep a
 * revoked editor's access alive.
 */
export function EditorSharingPanel({
  planId,
  ownerUserId,
  members,
  editors,
  grantAction,
  revokeAction,
}: {
  planId: string;
  ownerUserId: string;
  members: readonly SharingMember[];
  editors: readonly EditorView[];
  grantAction: (
    state: SharingFormState,
    formData: FormData,
  ) => Promise<SharingFormState>;
  revokeAction: (
    state: SharingFormState,
    formData: FormData,
  ) => Promise<SharingFormState>;
}) {
  const [grantState, grantFormAction, grantPending] = useActionState(
    grantAction,
    initialSharingFormState,
  );
  const [revokeState, revokeFormAction, revokePending] = useActionState(
    revokeAction,
    initialSharingFormState,
  );
  const [selected, setSelected] = useState("");

  const choices = eligibleEditors(members, ownerUserId);
  const editorIds = new Set(editors.map((editor) => editor.userId));

  return (
    <Card className="mt-6">
      <h2 className="font-display text-lg font-medium">Chia sẻ bản nháp</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Chủ sở hữu cấp hoặc thu hồi quyền xem và sửa cho từng thành viên đang
        hoạt động của nhóm. Thành viên được cấp quyền không thể Lưu hay xuất bản
        lịch trình.
      </p>

      {grantState.error !== null && (
        <Alert tone="error" className="mt-3">
          {grantState.error}
        </Alert>
      )}
      {revokeState.error !== null && (
        <Alert tone="error" className="mt-3">
          {revokeState.error}
        </Alert>
      )}
      {grantState.message !== null && (
        <Alert tone="success" className="mt-3">
          {grantState.message}
        </Alert>
      )}
      {revokeState.message !== null && (
        <Alert tone="success" className="mt-3">
          {revokeState.message}
        </Alert>
      )}

      <form
        action={grantFormAction}
        className="mt-4 flex flex-wrap items-end gap-2"
      >
        <input type="hidden" name="planId" value={planId} />
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          <span className="text-xs text-muted-foreground">
            Thành viên trong nhóm
          </span>
          <select
            name="userId"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            required
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
          >
            <option value="">Chọn thành viên</option>
            {choices.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
                {editorIds.has(member.userId) ? " (đã có quyền)" : ""}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={grantPending || choices.length === 0 || selected === ""}
        >
          {grantPending ? "Đang cấp..." : "Cấp quyền"}
        </Button>
      </form>

      {choices.length === 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Nhóm hiện không có thành viên đang hoạt động nào khác để cấp quyền.
        </p>
      )}

      <h3 className="mt-5 text-sm font-semibold">Người đang được chia sẻ</h3>
      {editors.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">
          Chưa có ai được cấp quyền chỉnh sửa bản nháp này.
        </p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-border/70">
          {editors.map((editor) => (
            <li
              key={editor.userId}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <span>
                {editor.displayName}
                <span className="ml-2 text-xs text-muted-foreground">
                  {editor.status === "active"
                    ? "đang hoạt động"
                    : "không còn hoạt động"}
                </span>
              </span>
              <form action={revokeFormAction}>
                <input type="hidden" name="planId" value={planId} />
                <input type="hidden" name="userId" value={editor.userId} />
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  disabled={revokePending}
                >
                  {revokePending ? "Đang thu hồi..." : "Thu hồi"}
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
