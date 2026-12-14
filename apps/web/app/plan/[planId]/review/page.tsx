import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { formatVnd } from "../../../../lib/format";
import { messageForProblem } from "../../../../lib/problems";
import { getGroup, getPlace } from "../../../../lib/api";
import { getAccessToken } from "../../../../lib/session";
import { scheduleRows, StopRow } from "../../../../components/stop-row";
import { Alert } from "../../../../components/ui/alert";
import { Badge } from "../../../../components/ui/badge";
import { Card } from "../../../../components/ui/card";
import { SubmitButton } from "../../../../components/ui/submit-button";
import { confirmAndSave } from "../../actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Xem lại và lưu",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  empty: "Cần giữ lại ít nhất một điểm dừng.",
  "group-required":
    "Chọn nhóm trước khi lưu: lịch trình chỉ được chia sẻ trong một nhóm.",
  PLAN_REVISION_CONFLICT:
    "Bản nháp đã thay đổi ở nơi khác. Mở lại trang này rồi xem lại.",
  PLAN_STATE_CONFLICT: "Bản nháp không còn ở trạng thái lưu được.",
};

/**
 * Confirmation 2: the user reviews the schedule and the spending per member,
 * edits it if needed, and presses Save.
 *
 * Nothing is shared before Save: the draft is still private to its owner.
 */
export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { planId } = await params;
  const draft = await requireDraft(planId, `/plan/${planId}/review`);
  const rows = scheduleRows(draft.schedule);
  const token = await getAccessToken();

  const names = new Map<string, string>();
  await Promise.all(
    [...new Set(rows.map((row) => row.stop.placeId))].map(async (placeId) => {
      try {
        const detail = await getPlace(placeId);

        names.set(placeId, detail.place.name);
      } catch {
        names.set(placeId, placeId);
      }
    }),
  );

  // Member names are only read for display; they never leave the server.
  const memberNames = new Map<string, string>();

  if (draft.groupId !== null && token !== null) {
    try {
      const group = await getGroup(token, draft.groupId);

      for (const member of group.members) {
        memberNames.set(member.userId, member.displayName);
      }
    } catch {
      // A group the caller cannot read simply stays unnamed.
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Bước 2 / 2
      </p>
      <h1 className="mt-1 text-2xl font-semibold">Xem lại và lưu</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Kiểm tra lịch trình và chi phí từng thành viên. Sửa nếu cần, rồi bấm Lưu
        để chia sẻ cho nhóm.
      </p>

      <Suspense fallback={null}>
        <ErrorMessage searchParams={searchParams} />
      </Suspense>

      <Card className="mt-6">
        <h2 className="text-lg font-medium">Chi phí dự kiến</h2>
        {draft.cost.status === "computed" ? (
          <>
            <p className="mt-1 text-sm">
              Tổng: <strong>{formatVnd(draft.cost.groupTotal)}</strong>
              {draft.cost.groupBudget === null
                ? ""
                : ` / ngân sách nhóm ${formatVnd(draft.cost.groupBudget)}`}
            </p>
            <ul className="mt-2 text-sm">
              {draft.cost.memberSpending.map((entry) => (
                <li key={entry.memberId} className="flex justify-between gap-2">
                  <span>
                    {memberNames.get(entry.memberId) ?? entry.memberId}
                  </span>
                  <span className="flex items-center gap-2">
                    {formatVnd(entry.amount)}
                    {entry.withinCap ? (
                      <Badge tone="success">trong mức</Badge>
                    ) : (
                      <Badge tone="danger">vượt mức</Badge>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {!draft.cost.passed && (
              <p className="mt-2 text-sm text-warning">
                Lịch trình vượt ngân sách nhóm hoặc mức chi của một thành viên.
              </p>
            )}
          </>
        ) : (
          <p className="mt-1 text-sm text-warning">
            Chưa tính được chi phí: {draft.cost.reason}
          </p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Chi phí do backend tính bằng giá của dữ liệu, không do model.
        </p>
      </Card>

      <Card className="mt-4">
        <form action={confirmAndSave}>
          <input type="hidden" name="planId" value={draft.planId} />
          <input type="hidden" name="etag" value={draft.etag} />
          <input type="hidden" name="groupId" value={draft.groupId ?? ""} />
          <input type="hidden" name="stopCount" value={rows.length} />

          <ul className="flex flex-col gap-2">
            {rows.map((row) => (
              <StopRow
                key={`${row.date}-${row.index}`}
                index={row.index}
                date={row.date}
                stop={row.stop}
                placeName={names.get(row.stop.placeId) ?? row.stop.placeId}
              />
            ))}
          </ul>

          {draft.groupId === null && (
            <Alert tone="warning" className="mt-4" title="Chưa chọn nhóm">
              Lịch trình này chưa thuộc nhóm nào. Quay lại bước tạo và nhập id
              nhóm trước khi lưu, nếu không backend sẽ từ chối.
            </Alert>
          )}

          <SubmitButton pendingLabel="Đang lưu…" className="mt-4">
            Lưu và chia sẻ cho nhóm
          </SubmitButton>
        </form>
      </Card>

      <p className="mt-6 text-sm">
        <Link href={`/plan/${draft.planId}/candidates`} className="underline">
          Quay lại bước 1
        </Link>
        {draft.groupId !== null && (
          <>
            {" · "}
            <Link href={`/groups/${draft.groupId}`} className="underline">
              Xem nhóm
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

async function ErrorMessage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  if (error === undefined) {
    return null;
  }

  const message =
    ERROR_MESSAGES[error] ?? messageForProblem({ status: 400, code: error });

  return (
    <Alert tone="error" className="mt-4">
      {message}
    </Alert>
  );
}
