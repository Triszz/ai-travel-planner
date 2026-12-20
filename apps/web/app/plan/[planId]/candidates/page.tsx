import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { getPlace } from "../../../../lib/api";
import type { CostPreview } from "../../../../lib/api";
import { formatVnd } from "../../../../lib/format";
import { messageForProblem } from "../../../../lib/problems";
import {
  scheduleDays,
  clockOf,
  scheduleBlockers,
} from "../../../../lib/schedule-view";
import {
  CandidateEditor,
  type CandidateDay,
  type CandidatePlace,
} from "../../../../components/travel/candidate-editor";
import { Alert } from "../../../../components/ui/alert";
import { Badge } from "../../../../components/ui/badge";
import { Card } from "../../../../components/ui/card";
import { EmptyState } from "../../../../components/ui/state-message";
import { ProblemReportForm } from "../../../../components/problem-reports/problem-report-form";
import { submitProblemReportAction } from "../../../problem-reports/actions";
import { confirmCandidates } from "../../actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Chọn điểm dừng",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  empty: "Cần giữ lại ít nhất một điểm dừng.",
  "invalid-stop":
    "Một điểm dừng thiếu giờ hoặc ngày. Nhập lại giờ cho điểm được báo lỗi rồi gửi lại.",
  "time-order":
    "Có điểm dừng kết thúc không sau lúc bắt đầu. Sửa lại giờ của điểm đó.",
  PLAN_REVISION_CONFLICT:
    "Bản nháp đã thay đổi ở nơi khác. Mở lại trang này rồi chọn lại.",
  PLAN_STATE_CONFLICT: "Bản nháp không còn ở trạng thái sửa được.",
};

/** A place that could not be loaded: the stop is still shown, by its id. */
function fallbackPlace(placeId: string): CandidatePlace {
  return {
    name: placeId,
    category: "",
    categoryLabel: "",
    district: null,
    address: null,
    menu: [],
  };
}

/**
 * Confirmation 1: the user reviews, keeps or removes candidate stops and
 * edits their times.
 *
 * Only the owner can open this page: the API answers anyone else with the
 * uniform 404, which `requireDraft` turns into `notFound()`. Nothing is shared
 * here, and the draft is left untouched until the form is submitted.
 */
export default async function CandidatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ error?: string; runId?: string }>;
}) {
  const { planId } = await params;
  const { runId } = await searchParams;
  const draft = await requireDraft(planId, `/plan/${planId}/candidates`);
  const days = scheduleDays(draft.schedule);

  // Place information is public, so it needs no token. One request per unique
  // place, and a failed one costs only that place's details: the stop stays
  // with its id.
  const places = new Map<string, CandidatePlace>();
  await Promise.all(
    [...new Set(days.flatMap((day) => day.stops.map((s) => s.stop.placeId)))]
      .filter((placeId) => placeId.trim() !== "")
      .map(async (placeId) => {
        try {
          const detail = await getPlace(placeId);

          places.set(placeId, {
            name: detail.place.name,
            category: detail.place.category,
            categoryLabel: detail.place.categoryVi,
            district: detail.place.district,
            address: detail.place.address,
            menu: detail.menuItems.map((item) => ({
              itemId: item.itemId,
              name: item.name,
            })),
          });
        } catch {
          places.set(placeId, fallbackPlace(placeId));
        }
      }),
  );

  const candidateDays: CandidateDay[] = days.map((day) => ({
    date: day.date,
    stops: day.stops.map((view) => ({
      index: view.index,
      position: view.position,
      date: day.date,
      placeId: view.stop.placeId,
      start: clockOf(view.stop.startAt),
      end: clockOf(view.stop.endAt),
      rawStart: view.stop.startAt,
      rawEnd: view.stop.endAt,
      items: view.stop.selectedItems.map((item) => ({
        itemId: item.itemId,
        quantity: item.quantity,
        memberIds: item.memberIds,
      })),
      place: places.get(view.stop.placeId) ?? fallbackPlace(view.stop.placeId),
    })),
  }));

  const stopTotal = candidateDays.reduce(
    (total, day) => total + day.stops.length,
    0,
  );

  // The places a report can name: every stop of this draft, once, with the
  // name the page already loaded. The report form needs at least one, and the
  // empty case is handled by the editor's own empty state above.
  const reportablePlaces = [
    ...new Map(
      candidateDays
        .flatMap((day) => day.stops)
        .map((stop) => [
          stop.placeId,
          { placeId: stop.placeId, name: stop.place.name },
        ]),
    ).values(),
  ];

  // Reasons the request would be rejected by the backend structure check, so
  // the form is not sent at all. They are listed, never fixed silently.
  const blocking = scheduleBlockers(draft.schedule);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Bước 1 / 2</p>
        <h1 className="display-title mt-2 text-3xl">Chọn điểm dừng</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Đây là lịch trình agent vừa gợi ý. Bỏ tick để loại một điểm, sửa giờ
          nếu cần, rồi xem lại ở bước sau.
        </p>
      </header>

      <Suspense fallback={null}>
        <ErrorMessage searchParams={searchParams} />
      </Suspense>

      {stopTotal === 0 ? (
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
        <>
          <Card className="mt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-base font-semibold">
                Chi phí dự kiến
              </h2>
              <span className="text-xs text-muted-foreground">
                {candidateDays.length} ngày · {stopTotal} điểm dừng
              </span>
            </div>
            <CostSummary cost={draft.cost} />
          </Card>

          <div className="mt-6">
            <CandidateEditor
              action={confirmCandidates}
              planId={draft.planId}
              etag={draft.etag}
              days={candidateDays}
              blocking={blocking}
            />
          </div>

          {/*
            Report a problem on a stop of this run. It is offered here, not
            only on the place page, because this is where a member sees the
            agent's choices: the run id is the real one of this run, so the
            report can be found from the run's log.
          */}
          <section aria-labelledby="bao-cao-run" className="mt-10">
            <h2 id="bao-cao-run" className="font-display text-xl font-semibold">
              Báo cáo vấn đề
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Có điểm dừng nào đóng cửa, sai giá, quá xa hay không phù hợp?
              {runId === undefined
                ? " Báo cáo này không gắn với lượt chạy nào."
                : " Báo cáo sẽ được gắn với lượt chạy này."}
            </p>
            <div className="mt-3">
              <ProblemReportForm
                action={submitProblemReportAction}
                places={reportablePlaces}
                {...(runId === undefined ? {} : { runId })}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              <Link href="/problem-reports" className="underline">
                Báo cáo của tôi
              </Link>
            </p>
          </section>
        </>
      )}

      <p className="mt-8 text-sm">
        <Link href="/plan" className="underline">
          Huỷ và tạo lại
        </Link>
      </p>
    </div>
  );
}
/**
 * The backend's cost preview.
 *
 * It is shown as it arrives and never recomputed here: an `unavailable`
 * preview is explained, not replaced by a guess, and it is never shown as
 * `0đ`, which would read as a free trip.
 */
function CostSummary({ cost }: { cost: CostPreview }) {
  if (cost.status === "unavailable") {
    return (
      <div className="mt-2 text-sm">
        <p className="text-warning">
          Chưa tính được chi phí cho lịch trình này.
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {costReason(cost.reason)} Đây không phải là 0đ: chỉ là chưa có con số.
          Bạn vẫn có thể xem lại lịch trình, và backend sẽ kiểm tra ngân sách
          khi Lưu.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-1 text-sm">
      <p>
        Tổng ước tính: <strong>{formatVnd(cost.groupTotal)}</strong>
        {cost.groupBudget === null
          ? ""
          : ` / ngân sách nhóm ${formatVnd(cost.groupBudget)}`}
      </p>
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Chi phí do backend tính từ giá của dữ liệu, không do model.</span>
        {cost.withinGroupBudget ? (
          <Badge tone="success">trong ngân sách nhóm</Badge>
        ) : (
          <Badge tone="danger">vượt ngân sách nhóm</Badge>
        )}
      </p>
      {!cost.passed && (
        <p className="text-xs text-warning">
          Lịch trình vượt ngân sách nhóm hoặc mức chi của một thành viên. Chi
          tiết từng người ở bước xem lại.
        </p>
      )}
    </div>
  );
}

/**
 * A Vietnamese explanation of the backend's reason code.
 *
 * The codes come from the budget calculator, and each one means the data is
 * missing or inconsistent, never that the trip costs nothing.
 */
function costReason(reason: string): string {
  switch (reason) {
    case "budget-data-unavailable":
      return "Bản nháp chưa đủ dữ liệu ngân sách để đối chiếu.";
    case "item-price-not-found":
      return "Một mục đã chọn không còn giá trong dữ liệu.";
    case "no-active-members":
      return "Nhóm không có thành viên đang hoạt động.";
    case "invalid-group-members":
      return "Dữ liệu thành viên của nhóm không hợp lệ.";
    case "member-not-active":
      return "Một thành viên được gán cho mục đã không còn hoạt động.";
    default:
      return "Dữ liệu giá hoặc ngân sách của lịch trình chưa đầy đủ.";
  }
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
