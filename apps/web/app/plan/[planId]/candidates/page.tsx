import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { getPlace } from "../../../../lib/api";
import { messageForProblem } from "../../../../lib/problems";
import { scheduleRows, StopRow } from "../../../../components/stop-row";
import { Alert } from "../../../../components/ui/alert";
import { Card } from "../../../../components/ui/card";
import { SubmitButton } from "../../../../components/ui/submit-button";
import { EmptyState } from "../../../../components/ui/state-message";
import { confirmCandidates } from "../../actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Chọn điểm dừng",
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
  const draft = await requireDraft(planId, `/plan/${planId}/candidates`);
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

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Bước 1 / 2
      </p>
      <h1 className="mt-1 text-2xl font-semibold">Chọn điểm dừng</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Bỏ tick để loại một điểm, giữ tick để ghim nó vào lịch trình. Giờ có thể
        sửa trực tiếp.
      </p>

      <Suspense fallback={null}>
        <ErrorMessage searchParams={searchParams} />
      </Suspense>

      {rows.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="Chưa có điểm dừng"
            description="Lịch trình nháp này không có điểm dừng nào. Hãy tạo lại với mô tả khác."
            headingLevel={2}
            action={
              <Link
                href="/plan"
                className="text-sm font-medium text-primary underline"
              >
                Tạo lại
              </Link>
            }
          />
        </div>
      ) : (
        <Card className="mt-6">
          <form action={confirmCandidates}>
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

            <SubmitButton pendingLabel="Đang cập nhật…" className="mt-4">
              Xác nhận và xem lịch trình
            </SubmitButton>
          </form>
        </Card>
      )}

      <p className="mt-6 text-sm">
        <Link href="/plan" className="underline">
          Huỷ và tạo lại
        </Link>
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
