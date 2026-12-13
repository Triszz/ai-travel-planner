import type { Metadata } from "next";
import Link from "next/link";

import { getPlace } from "../../../../lib/api";
import { scheduleRows, StopRow } from "../../../../components/stop-row";
import { confirmCandidates } from "../../actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Chọn điểm dừng — AI Travel Planner",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  empty: "Cần giữ lại ít nhất một điểm dừng.",
  PLAN_REVISION_CONFLICT:
    "Bản nháp đã thay đổi ở nơi khác. Mở lại trang này rồi chọn lại.",
  PLAN_STATE_CONFLICT: "Bản nháp không còn ở trạng thái sửa được.",
};

/**
 * Confirmation 1: the user pins or removes candidate stops.
 *
 * Only the owner can open this page: the API answers anyone else with the
 * uniform 404, which `requireDraft` turns into `notFound()`.
 */
export default async function CandidatesPage({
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

  // Names come from the public place detail; a missing place keeps its id.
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

  const message =
    error === undefined
      ? null
      : (ERROR_MESSAGES[error] ?? `Yêu cầu không được xử lý (${error}).`);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Bước 1: chọn điểm dừng</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Bỏ tick để loại một điểm, giữ tick để ghim nó vào lịch trình. Giờ có thể
        sửa trực tiếp.
      </p>

      {message !== null && (
        <p
          role="alert"
          className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {message}
        </p>
      )}

      <form action={confirmCandidates} className="mt-6">
        <input type="hidden" name="planId" value={draft.planId} />
        <input type="hidden" name="etag" value={draft.etag} />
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
          Xác nhận và xem lịch trình
        </button>
      </form>

      <p className="mt-6 text-sm">
        <Link href="/plan" className="underline">
          Huỷ và tạo lại
        </Link>
      </p>
    </main>
  );
}
