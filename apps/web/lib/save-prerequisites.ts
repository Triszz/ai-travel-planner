/**
 * What the review page knows about the draft's group and cost.
 *
 * The Save endpoint requires a group the owner is still an active member of,
 * and a validator that accepts the exact revision. None of that is decided in
 * the browser: this module only turns what the backend already returned into a
 * short, Vietnamese explanation, so the page can say why Save is or is not
 * available instead of offering a button that would fail.
 */

import type { CostPreview, GroupView, PlanDraft } from "./api";

/** The group of a draft, as far as the page could verify it. */
export type GroupState =
  | { readonly status: "ok"; readonly group: GroupView }
  /** The draft belongs to no group: Save answers `409 plan-state-conflict`. */
  | { readonly status: "missing" }
  /** The caller cannot read the group any more: Save answers `404`. */
  | { readonly status: "inaccessible" }
  /** The group call failed for another reason (network, 5xx, ...). */
  | { readonly status: "unknown"; readonly message: string };

/**
 * Reads the group of a draft.
 *
 * A group the caller cannot read is the same uniform `404` as a group that does
 * not exist, and it means the same thing for Save: the owner is not an active
 * member any more. Any other failure is not proof either way, so it is reported
 * as unknown rather than as a lost membership.
 */
export async function readGroup(
  draft: PlanDraft,
  load: (groupId: string) => Promise<GroupView>,
  isNotFound: (error: unknown) => boolean,
  describe: (error: unknown) => string,
): Promise<GroupState> {
  if (draft.groupId === null) {
    return { status: "missing" };
  }

  try {
    return { status: "ok", group: await load(draft.groupId) };
  } catch (error) {
    if (isNotFound(error)) {
      return { status: "inaccessible" };
    }

    return { status: "unknown", message: describe(error) };
  }
}

/** A computed cost preview, the only shape that carries a number. */
export type ComputedCost = Extract<CostPreview, { status: "computed" }>;

/** The three states of the backend's cost preview, kept apart. */
export type CostState =
  | { readonly status: "passed"; readonly cost: ComputedCost }
  | { readonly status: "failed"; readonly cost: ComputedCost }
  | { readonly status: "unavailable"; readonly reason: string };

/**
 * Classifies the cost preview.
 *
 * `unavailable` is its own state and never `passed`: the backend could not
 * price the schedule, which says nothing about whether it fits the budget. It
 * is also never shown as `0đ`.
 */
export function costState(cost: CostPreview): CostState {
  if (cost.status === "unavailable") {
    return { status: "unavailable", reason: cost.reason };
  }

  return cost.passed ? { status: "passed", cost } : { status: "failed", cost };
}

/** Why the draft cannot be saved yet, in Vietnamese. Empty when it can. */
export function saveBlockers(
  draft: PlanDraft,
  group: GroupState,
  cost: CostState,
  scheduleProblems: readonly string[],
): string[] {
  const blockers: string[] = [];

  if (draft.status !== "draft") {
    blockers.push(
      `Bản nháp không còn ở trạng thái sửa được (${draft.status}).`,
    );
  }

  switch (group.status) {
    case "missing":
      blockers.push(
        "Lịch trình này không thuộc nhóm nào. Backend từ chối lưu, và hiện chưa có cách gắn nhóm cho bản nháp đã tạo: hãy tạo lại lịch trình và nhập id nhóm ngay từ đầu.",
      );
      break;
    case "inaccessible":
      blockers.push(
        "Không tìm thấy nhóm này, hoặc bạn không còn là thành viên đang hoạt động. Backend sẽ từ chối lưu.",
      );
      break;
    case "unknown":
      blockers.push(
        `Chưa kiểm tra được nhóm: ${group.message} Hãy tải lại trang trước khi lưu.`,
      );
      break;
    case "ok":
      break;
  }

  blockers.push(...scheduleProblems);

  if (cost.status === "failed") {
    blockers.push(
      "Chi phí vượt ngân sách nhóm hoặc mức chi của một thành viên. Sửa lịch trình rồi thử lại.",
    );
  }

  return blockers;
}

/**
 * What is worth saying about a cost that is not a blocker.
 *
 * An unavailable preview does not stop Save on its own: the contract has the
 * backend run the same calculator during Save and reject the plan if it does
 * not fit. The user is told that the button is a real gamble, not a checked
 * save.
 */
export function costCaution(cost: CostState): string | null {
  if (cost.status !== "unavailable") {
    return null;
  }

  return `Chưa tính được chi phí (${costReason(cost.reason)}), nên chưa biết lịch trình có vừa ngân sách không. Backend vẫn kiểm tra lại khi lưu và có thể từ chối.`;
}

/**
 * A Vietnamese explanation of the backend's reason code.
 *
 * The codes come from the budget calculator, and each one means the data is
 * missing or inconsistent, never that the trip costs nothing.
 */
export function costReason(reason: string): string {
  switch (reason) {
    case "budget-data-unavailable":
      return "bản nháp chưa đủ dữ liệu ngân sách để đối chiếu";
    case "item-price-not-found":
      return "một mục đã chọn không còn giá trong dữ liệu";
    case "no-active-members":
      return "nhóm không có thành viên đang hoạt động";
    case "invalid-group-members":
      return "dữ liệu thành viên của nhóm không hợp lệ";
    case "member-not-active":
      return "một thành viên được gán cho mục đã không còn hoạt động";
    default:
      return "dữ liệu giá hoặc ngân sách của lịch trình chưa đầy đủ";
  }
}
