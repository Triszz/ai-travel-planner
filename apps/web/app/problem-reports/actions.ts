"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApiError,
  NetworkError,
  submitProblemReport,
  type ProblemCategory,
} from "../../lib/api";
import {
  initialProblemReportFormState,
  validateProblemReport,
  type ProblemReportFormState,
} from "../../lib/problem-report-form";
import { messageForProblem } from "../../lib/problems";
import { getAccessToken } from "../../lib/session";

/**
 * Submits one problem report for a place.
 *
 * The token is re-read from the http-only cookie: an action is reachable by a
 * direct POST, so the form that rendered it is never the authority. No member
 * id is sent, because the API takes the reporter from the token.
 *
 * `runId` is forwarded only when the page had a real one. It is never
 * generated here: a report with an invented run id would look correlated with
 * a run that never happened.
 */
export async function submitProblemReportAction(
  state: ProblemReportFormState,
  formData: FormData,
): Promise<ProblemReportFormState> {
  const placeId = String(formData.get("placeId") ?? "");
  const category = String(formData.get("category") ?? "");
  const detail = String(formData.get("detail") ?? "");
  const runId = String(formData.get("runId") ?? "");
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(`/places/${placeId}`)}`);
  }

  const problem = validateProblemReport(category, detail);

  if (problem !== null) {
    return {
      ...initialProblemReportFormState(),
      category,
      detail,
      fieldError: problem,
    };
  }

  try {
    const result = await submitProblemReport(token, {
      placeId,
      category: category as ProblemCategory,
      detail,
      ...(runId === "" ? {} : { runId }),
    });

    revalidatePath(`/places/${placeId}`);
    revalidatePath("/problem-reports");

    return {
      category: "",
      detail: "",
      fieldError: null,
      error: null,
      result: result.created ? "created" : "duplicate",
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ...initialProblemReportFormState(),
        category,
        detail,
        error: messageForProblem(error),
      };
    }

    if (error instanceof NetworkError) {
      return {
        ...initialProblemReportFormState(),
        category,
        detail,
        error: "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      };
    }

    throw error;
  }
}
