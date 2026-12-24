"use server";

import { redirect } from "next/navigation";

import {
  ApiError,
  createDraft,
  getGroup,
  NetworkError,
} from "../../../lib/api";
import type { Schedule } from "../../../lib/api";
import { messageForProblem } from "../../../lib/problems";
import { isValidUuid } from "../../../lib/validation";
import { getAccessToken } from "../../../lib/session";
import {
  manualProblems,
  scheduleFromManualDays,
  unknownPayerProblems,
} from "../../../lib/manual-mode";
import type { ManualDay } from "../../../lib/manual-mode";
import {
  initialManualState,
  type ManualFormState,
  type ManualValues,
} from "../../../lib/manual-form";

/**
 * The Manual Mode actions.
 *
 * Manual Mode is not a second backend. A hand-built schedule is stored with
 * the same endpoints an agent draft uses (`POST /plans`, `PATCH`, Save), so
 * the same ownership, membership, validator and budget rules apply, and the
 * same Save boundary publishes it. These actions only carry the form to them.
 *
 * Like every action, they re-read the session: an action is reachable by a
 * direct POST, so the page that rendered the form is never the authority.
 */

async function requireToken(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login");
  }

  return token;
}

/** Reads one day's stops back from the form's hidden JSON field. */
function parseDays(formData: FormData): ManualDay[] | null {
  try {
    const value = JSON.parse(String(formData.get("days") ?? "[]"));

    return Array.isArray(value) ? (value as ManualDay[]) : null;
  } catch {
    return null;
  }
}

function readValues(formData: FormData): ManualValues {
  return {
    date: String(formData.get("date") ?? ""),
    groupId: String(formData.get("groupId") ?? ""),
  };
}

/**
 * Starts a Manual Mode plan: stores the schedule as a private draft.
 *
 * The group is checked first, like the agent form does, so a group the caller
 * cannot read is reported before anything is written. The draft is private to
 * its owner until Save.
 */
export async function startManualPlan(
  _previous: ManualFormState,
  formData: FormData,
): Promise<ManualFormState> {
  const token = await requireToken();
  const values = readValues(formData);
  const days = parseDays(formData);

  const fail = (message: string): ManualFormState => ({
    ...initialManualState(values),
    phase: "failed",
    error: message,
  });

  if (days === null) {
    return fail("Không đọc được lịch trình vừa nhập. Hãy thêm lại điểm dừng.");
  }

  if (!isValidUuid(values.groupId.trim())) {
    return {
      ...initialManualState(values),
      fieldErrors: {
        groupId: "Chọn một nhóm trong danh sách nhóm của bạn.",
      },
    };
  }

  const problems = manualProblems(days);

  if (problems.length > 0) {
    return { ...initialManualState(values), problems };
  }

  let schedule: Schedule;

  try {
    schedule = scheduleFromManualDays(days);
  } catch {
    return fail("Không đọc được lịch trình vừa nhập. Hãy thêm lại điểm dừng.");
  }

  let groupMembers: readonly {
    readonly userId: string;
    readonly status: string;
  }[] = [];

  try {
    const group = await getGroup(token, values.groupId.trim());

    groupMembers = group.members;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return {
        ...initialManualState(values),
        fieldErrors: {
          groupId:
            "Không tìm thấy nhóm này, hoặc bạn không còn là thành viên. Chọn lại nhóm ở trang Nhóm.",
        },
      };
    }

    return fail(
      error instanceof ApiError
        ? messageForProblem(error)
        : "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
    );
  }

  // The action is reachable by a direct POST, so a payer who is not an active
  // member of the chosen group is refused here, before anything is stored.
  // The backend validator still judges the schedule again at Save.
  const activeMemberIds = new Set(
    groupMembers
      .filter((member) => member.status === "active")
      .map((member) => member.userId),
  );
  const payerProblems = unknownPayerProblems(days, activeMemberIds);

  if (payerProblems.length > 0) {
    return { ...initialManualState(values), problems: payerProblems };
  }

  let planId: string;

  // The measured request of this page open, if the page could open one. Both
  // values are echoed from hidden fields; the backend stores them on the plan
  // and Save reads them from there, so an edit cannot change them.
  const requestId = String(formData.get("requestId") ?? "");
  const mode = String(formData.get("mode") ?? "");

  try {
    const draft = await createDraft(token, {
      schedule,
      groupId: values.groupId.trim(),
      // No trip context: the API refuses a partial one (tripDate, hoursFrom,
      // hoursTo and startingPoint go together), and the manual page only
      // collects a date. The day is already carried by the schedule itself.
      ...(requestId === "" ? {} : { requestId, mode }),
    });

    planId = draft.planId;
  } catch (error) {
    if (error instanceof ApiError || error instanceof NetworkError) {
      return fail(
        error instanceof ApiError
          ? messageForProblem(error)
          : "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      );
    }

    throw error;
  }

  redirect(`/plan/${planId}/review`);
}
