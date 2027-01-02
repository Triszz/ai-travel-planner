import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  ApiError,
  getGeneratedSchedule,
  getGroup,
  getPlace,
  getShortlist,
  listGroups,
} from "../../../../lib/api";
import type { ShortlistView } from "../../../../lib/api";
import { requireAccessToken } from "../../../../lib/session";
import {
  opinionsOf,
  participantNames,
  stepOf,
} from "../../../../lib/shortlist";
import { isValidUuid } from "../../../../lib/validation";
import { ShortlistBoard } from "../../../../components/travel/shortlist-board";
import type { ShortlistRow } from "../../../../components/travel/shortlist-board";
import { Alert } from "../../../../components/ui/alert";
import { changeCandidate, confirmSelection, createSchedule } from "./actions";

export const metadata: Metadata = {
  title: "Chọn địa điểm",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * Confirmation 1: the owner reviews the scored places before any schedule
 * exists. The API answers anyone else with the uniform 404.
 */
export default async function ShortlistPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;

  if (!isValidUuid(runId)) {
    notFound();
  }

  const path = `/plan/shortlist/${runId}`;
  const token = await requireAccessToken(path);
  let view: ShortlistView;

  try {
    view = await getShortlist(token, runId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }

    if (error instanceof ApiError && error.status === 401) {
      redirect(`/login?next=${encodeURIComponent(path)}`);
    }

    throw error;
  }

  const step = stepOf(view.status);
  const { candidates } = view.shortlist;
  const names = await namesFor(token, view);

  // A place that cannot be loaded keeps its row, shown by its id.
  const rows: ShortlistRow[] = await Promise.all(
    candidates.map(async (candidate) => {
      const base = {
        candidateId: candidate.candidateId,
        selected: candidate.selection,
        pinned: candidate.pinned,
        opinions: opinionsOf(candidate, names),
      };

      try {
        const { place } = await getPlace(candidate.placeId);

        return {
          ...base,
          name: place.name,
          category: place.category,
          categoryLabel: place.categoryVi,
          location: `${place.district} · ${place.address}`,
        };
      } catch {
        return {
          ...base,
          name: candidate.placeId,
          category: "",
          categoryLabel: "",
          location: null,
        };
      }
    }),
  );

  const planId =
    step === "done" ? (await getGeneratedSchedule(token, runId)).planId : null;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Chọn địa điểm</p>
        <h1 className="display-title mt-2 text-3xl">Danh sách gợi ý</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Mỗi địa điểm có điểm và lý do cho từng người đi. Danh sách này chỉ
          mình bạn thấy, và chưa có lịch trình nào được tạo cho tới khi bạn xác
          nhận.
        </p>
      </header>

      {step === "collecting" && (
        <Alert tone="info">
          Đang thu thập địa điểm. Hãy tải lại trang sau ít phút.
        </Alert>
      )}
      {step === "collection-failed" && (
        <Alert tone="error">
          Không thu thập được danh sách địa điểm. Hãy tạo một yêu cầu mới.
        </Alert>
      )}
      {planId !== null && (
        <Alert tone="success" title="Lịch trình đã được tạo" className="mb-5">
          <Link
            href={`/plan/${planId}/candidates?runId=${encodeURIComponent(runId)}`}
            className="underline"
          >
            Mở lịch trình để xem lại
          </Link>
        </Alert>
      )}

      {rows.length > 0 && (
        <ShortlistBoard
          runId={view.runId}
          etag={view.etag}
          step={step}
          rows={rows}
          changeAction={changeCandidate}
          confirmAction={confirmSelection}
          scheduleAction={createSchedule}
        />
      )}

      <p className="mt-8 text-sm">
        <Link href="/plan" className="underline">
          Tạo yêu cầu mới
        </Link>
      </p>
    </div>
  );
}

/**
 * The names behind the score aliases.
 *
 * The shortlist view does not say which group it belongs to, so a name is used
 * only when exactly one of the caller's groups has the same aliases. Otherwise
 * the neutral labels stay: a score must never be shown under a wrong name.
 */
async function namesFor(
  token: string,
  view: ShortlistView,
): Promise<ReadonlyMap<string, string>> {
  const fallback = participantNames(null, []);
  const aliases = Object.keys(view.shortlist.candidates[0]?.scores ?? {});

  if (aliases.length <= 1) {
    return fallback;
  }

  try {
    const groups = (await listGroups(token)).filter(
      (group) => group.activeMemberCount === aliases.length,
    );
    const [group] = groups;

    if (group === undefined || groups.length !== 1) {
      return fallback;
    }

    return participantNames(
      group.userId,
      (await getGroup(token, group.id)).members,
    );
  } catch {
    return fallback;
  }
}
