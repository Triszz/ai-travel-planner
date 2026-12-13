import type { Metadata } from "next";
import Link from "next/link";

import { formatVnd, getGroup, getPlace } from "../../../../lib/api";
import { getAccessToken } from "../../../../lib/session";
import { scheduleRows, StopRow } from "../../../../components/stop-row";
import { confirmAndSave } from "../../actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Xem lại và lưu — AI Travel Planner",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  empty: "Cần giữ lại ít nhất một điểm dừng.",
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
  const { error } = await searchParams;
  const draft = await requireDraft(planId);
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

  const message =
    error === undefined
      ? null
      : (ERROR_MESSAGES[error] ?? `Yêu cầu không được xử lý (${error}).`);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Bước 2: xem lại và lưu</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Kiểm tra lịch trình và chi phí từng thành viên. Sửa nếu cần, rồi bấm Lưu
        để chia sẻ cho nhóm.
      </p>

      {message !== null && (
        <p
          role="alert"
          className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {message}
        </p>
      )}

      <section className="mt-6 rounded-lg border border-zinc-200 p-4">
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
                  <span>
                    {formatVnd(entry.amount)}
                    {entry.withinCap ? "" : " — vượt mức"}
                  </span>
                </li>
              ))}
            </ul>
            {!draft.cost.passed && (
              <p className="mt-2 text-sm text-amber-700">
                Lịch trình vượt ngân sách nhóm hoặc mức chi của một thành viên.
              </p>
            )}
          </>
        ) : (
          <p className="mt-1 text-sm text-amber-700">
            Chưa tính được chi phí: {draft.cost.reason}
          </p>
        )}
        <p className="mt-2 text-xs text-zinc-500">
          Chi phí do backend tính bằng giá của dữ liệu, không do model.
        </p>
      </section>

      <form action={confirmAndSave} className="mt-6">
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

        <button
          type="submit"
          className="mt-4 rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Lưu và chia sẻ cho nhóm
        </button>
      </form>

      <p className="mt-6 text-sm">
        <Link href={`/plan/${draft.planId}/candidates`} className="underline">
          Quay lại bước 1
        </Link>
      </p>
    </main>
  );
}
