import type { Metadata } from "next";
import Link from "next/link";

import {
  ApiError,
  getGroup,
  getPlace,
  listGroups,
  listPlanEditors,
} from "../../../../lib/api";
import { formatDate, formatVnd } from "../../../../lib/format";
import { messageForProblem } from "../../../../lib/problems";
import {
  costCaution,
  costReason,
  costState,
  readGroup,
  saveBlockers,
} from "../../../../lib/save-prerequisites";
import {
  scheduleDays,
  scheduleProblems,
  weekdayOf,
} from "../../../../lib/schedule-view";
import { forecastNotices } from "../../../../lib/save-state";
import { requireAccessToken } from "../../../../lib/session";
import { todayInVietnam } from "../../../../lib/validation";
import { StopRow } from "../../../../components/stop-row";
import { EditorSharingPanel } from "../../../../components/travel/editor-sharing-panel";
import { SaveForm } from "../../../../components/travel/save-form";
import { Badge } from "../../../../components/ui/badge";
import { Alert } from "../../../../components/ui/alert";
import { Card } from "../../../../components/ui/card";
import { confirmAndSave } from "../../actions";
import { grantEditorAction, revokeEditorAction } from "../sharing/actions";
import { requireDraft } from "../load-draft";

export const metadata: Metadata = {
  title: "Xem lại và lưu",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * Confirmation 2: the user reviews the schedule and the spending per member,
 * edits it if needed, and presses Save.
 *
 * The page states every prerequisite the Save endpoint will check, from the
 * data the backend already returned: the group and the caller's membership,
 * the cost preview, and the structure of the schedule. When one of them fails,
 * Save is disabled with the reason, rather than offered and then rejected.
 *
 * Nothing is shared before Save: the draft is still private to its owner.
 */
export default async function ReviewPage({
  params,
}: {
  params: Promise<{ planId: string }>;
}) {
  const { planId } = await params;
  const draft = await requireDraft(planId, `/plan/${planId}/review`);
  const token = await requireAccessToken(`/plan/${planId}/review`);
  const isOwner = draft.access === "owner";
  const days = scheduleDays(draft.schedule);
  const rows = days.flatMap((day) =>
    day.stops.map((view) => ({
      index: view.index,
      date: day.date,
      stop: view.stop,
    })),
  );

  const names = new Map<string, string>();
  const locations = new Map<string, string>();
  const itemNames = new Map<string, string>();
  await Promise.all(
    [...new Set(rows.map((row) => row.stop.placeId))].map(async (placeId) => {
      try {
        const detail = await getPlace(placeId);

        names.set(placeId, detail.place.name);
        locations.set(
          placeId,
          `${detail.place.district} · ${detail.place.address}`,
        );

        for (const item of detail.menuItems) {
          itemNames.set(item.itemId, item.name);
        }
      } catch {
        names.set(placeId, placeId);
      }
    }),
  );

  // The group is read with the caller's own token: the uniform 404 is exactly
  // what Save would answer if the owner is no longer an active member.
  const group = await readGroup(
    draft,
    (groupId) => getGroup(token, groupId),
    (error) => error instanceof ApiError && error.status === 404,
    (error) =>
      error instanceof ApiError
        ? messageForProblem(error)
        : "Không kết nối được tới máy chủ.",
  );

  const memberNames = new Map<string, string>();

  if (group.status === "ok") {
    for (const member of group.group.members) {
      memberNames.set(member.userId, member.displayName);
    }
  }

  const [groups, editors] =
    isOwner && draft.groupId !== null
      ? await Promise.all([
          listGroups(token),
          listPlanEditors(token, draft.planId),
        ])
      : ([[], null] as const);
  const caller = groups.find((item) => item.id === draft.groupId);

  const cost = costState(draft.cost);
  const blockers = saveBlockers(
    draft,
    group,
    cost,
    scheduleProblems(draft.schedule),
  );
  const caution = costCaution(cost);
  const canSave = isOwner && blockers.length === 0;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Bước 2 / 2</p>
        <h1 className="display-title mt-2 text-3xl">Xem lại và lưu</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Kiểm tra lịch trình và chi phí từng thành viên. Sửa nếu cần, rồi bấm
          Lưu để chia sẻ cho nhóm.
        </p>
      </header>

      <GroupCard group={group} />

      {isOwner && caller !== undefined && group.status === "ok" && (
        <EditorSharingPanel
          planId={draft.planId}
          ownerUserId={caller.userId}
          members={group.group.members}
          editors={editors?.editors ?? []}
          grantAction={grantEditorAction}
          revokeAction={revokeEditorAction}
        />
      )}

      <Card className="mt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-lg font-medium">Chi phí dự kiến</h2>
          {cost.status === "passed" && (
            <Badge tone="success">trong ngân sách</Badge>
          )}
          {cost.status === "failed" && (
            <Badge tone="danger">vượt ngân sách</Badge>
          )}
          {cost.status === "unavailable" && (
            <Badge tone="warning">chưa có chi phí</Badge>
          )}
        </div>

        {cost.status === "unavailable" ? (
          <p className="mt-2 text-sm text-warning">
            Chưa tính được chi phí: {costReason(cost.reason)}. Đây không phải là
            0đ, chỉ là chưa có con số.
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm">
              Tổng: <strong>{formatVnd(cost.cost.groupTotal)}</strong>
              {cost.cost.groupBudget === null
                ? ""
                : ` / ngân sách nhóm ${formatVnd(cost.cost.groupBudget)}`}
            </p>
            <ul className="mt-3 flex flex-col gap-1 divide-y divide-border/70 text-sm">
              {cost.cost.memberSpending.map((entry) => (
                <li
                  key={entry.memberId}
                  className="flex items-center justify-between gap-2 pt-1 first:pt-0"
                >
                  <span className="min-w-0 truncate">
                    {memberNames.get(entry.memberId) ?? entry.memberId}
                  </span>
                  <span className="flex shrink-0 items-center gap-2 tabular-nums">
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
            {!cost.cost.passed && (
              <p className="mt-2 text-sm text-warning">
                Lịch trình vượt ngân sách nhóm hoặc mức chi của một thành viên.
              </p>
            )}
          </>
        )}

        <p className="mt-2 text-xs text-muted-foreground">
          Chi phí do backend tính bằng giá của dữ liệu, không do model.
        </p>
      </Card>

      <Card className="mt-4">
        {!isOwner && draft.groupId !== null && (
          <Alert tone="info" className="mt-4">
            Bạn đang xem bản nháp với quyền chỉnh sửa được chia sẻ. Chỉ chủ sở
            hữu mới có thể Lưu và xuất bản lịch trình này.
          </Alert>
        )}

        <SaveForm
          key={draft.etag}
          action={confirmAndSave}
          planId={draft.planId}
          etag={draft.etag}
          groupId={draft.groupId ?? ""}
          stopCount={rows.length}
          canSave={canSave}
          blockers={blockers}
          caution={caution}
          notices={forecastNotices(
            todayInVietnam(),
            days.map((day) => day.date),
          )}
        >
          <ul className="flex flex-col gap-4">
            {days.map((day) => (
              <li key={day.date}>
                <header className="mb-2 flex flex-wrap items-baseline gap-x-2 border-b border-border/70 pb-1.5">
                  <h2 className="font-display text-base font-semibold">
                    {weekdayOf(day.date) ?? day.date}
                  </h2>
                  <span className="text-sm text-muted-foreground">
                    {formatDate(day.date)}
                  </span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {day.stops.length} điểm dừng
                  </span>
                </header>
                <ul className="flex flex-col gap-2">
                  {day.stops.map((view) => (
                    <StopRow
                      key={view.index}
                      index={view.index}
                      position={view.position}
                      date={day.date}
                      stop={view.stop}
                      placeName={
                        names.get(view.stop.placeId) ?? view.stop.placeId
                      }
                      location={locations.get(view.stop.placeId) ?? null}
                      itemNames={itemNames}
                      memberNames={memberNames}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </SaveForm>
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

/**
 * The group the plan will be shared with.
 *
 * It is named when it can be read, and the page says exactly what is wrong when
 * it cannot: a plan with no group, or one whose owner left, cannot be saved at
 * all, and hiding that until the button is pressed would be misleading.
 */
function GroupCard({
  group,
}: {
  group: Awaited<ReturnType<typeof readGroup>>;
}) {
  if (group.status === "ok") {
    return (
      <Card className="mt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-lg font-medium">Chia sẻ cho nhóm</h2>
          <span className="text-xs text-muted-foreground">
            {group.group.members.length} thành viên
          </span>
        </div>
        <p className="mt-1 text-sm">
          <strong>{group.group.name}</strong>
        </p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {group.group.members.map((member) => (
            <li key={member.userId}>
              <Badge tone={member.status === "active" ? "neutral" : "warning"}>
                {member.displayName}
              </Badge>
            </li>
          ))}
        </ul>
      </Card>
    );
  }

  return (
    <Card className="mt-6">
      <h2 className="font-display text-lg font-medium">Chia sẻ cho nhóm</h2>
      <p className="mt-1 text-sm text-warning">
        {group.status === "missing"
          ? "Lịch trình này chưa thuộc nhóm nào."
          : group.status === "inaccessible"
            ? "Không tìm thấy nhóm này, hoặc bạn không còn là thành viên đang hoạt động."
            : `Chưa kiểm tra được nhóm: ${group.message}`}
      </p>
    </Card>
  );
}
