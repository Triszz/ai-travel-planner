import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getGroup, listGroups, listPlanEditors } from "../../../../lib/api";
import { requireAccessToken } from "../../../../lib/session";
import { EditorSharingPanel } from "../../../../components/travel/editor-sharing-panel";
import { Card } from "../../../../components/ui/card";
import { requireDraft } from "../load-draft";
import { grantEditorAction, revokeEditorAction } from "./actions";

export const metadata: Metadata = {
  title: "Chia sẻ bản nháp",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The owner-only sharing screen.
 *
 * The page loads the draft through the same authorization gate as GET/PATCH,
 * then shows the panel only when that response names the caller as the owner.
 * The panel's grant and revoke actions carry no trusted role: the API derives
 * the caller from the session and re-checks every request.
 */
export default async function SharingPage({
  params,
}: {
  params: Promise<{ planId: string }>;
}) {
  const { planId } = await params;
  const draft = await requireDraft(planId, `/plan/${planId}/sharing`);
  const token = await requireAccessToken(`/plan/${planId}/sharing`);

  if (draft.access !== "owner") {
    notFound();
  }

  if (draft.groupId === null) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <header className="border-b border-border/70 pb-5">
          <p className="eyebrow">Chia sẻ bản nháp</p>
          <h1 className="display-title mt-2 text-3xl">Chia sẻ bản nháp</h1>
        </header>
        <Card className="mt-6">
          <p className="text-sm">
            Lịch trình này chưa thuộc nhóm nào. Hãy tạo lại bản nháp trong một
            nhóm trước khi cấp quyền chỉnh sửa.
          </p>
          <Link
            href={`/plan/${planId}/review`}
            className="mt-3 inline-block text-sm underline"
          >
            Quay lại xem lịch trình
          </Link>
        </Card>
      </div>
    );
  }

  const [group, editors, groups] = await Promise.all([
    getGroup(token, draft.groupId),
    listPlanEditors(token, planId),
    listGroups(token),
  ]);

  const caller = groups.find((item) => item.id === draft.groupId);

  if (caller === undefined) {
    notFound();
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Chủ sở hữu bản nháp</p>
        <h1 className="display-title mt-2 text-3xl">Chia sẻ bản nháp</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Cấp quyền cho từng thành viên đang hoạt động của nhóm. Người được cấp
          quyền xem và sửa được bản nháp này, nhưng chỉ bạn mới được Lưu.
        </p>
      </header>

      <EditorSharingPanel
        planId={planId}
        ownerUserId={caller.userId}
        members={group.members}
        editors={editors.editors}
        grantAction={grantEditorAction}
        revokeAction={revokeEditorAction}
      />

      <p className="mt-6 text-sm">
        <Link href={`/plan/${planId}/review`} className="underline">
          Quay lại xem lịch trình
        </Link>
      </p>
    </div>
  );
}
