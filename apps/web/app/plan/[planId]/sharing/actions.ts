"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApiError,
  grantPlanEditor,
  revokePlanEditor,
} from "../../../../lib/api";
import { messageForProblem } from "../../../../lib/problems";
import { getAccessToken } from "../../../../lib/session";
import { initialSharingFormState } from "../../../../lib/plan-editors";
import type { SharingFormState } from "../../../../lib/plan-editors";

/**
 * Grant and revoke are server actions: the http-only token never reaches the
 * browser, and the API derives the owner from that token on every request.
 * Form fields carry only the plan and the selected member id; no role, owner
 * or group identity is trusted from the client.
 */

async function requireToken(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login");
  }

  return token;
}

function failure(error: unknown): string {
  if (error instanceof ApiError) {
    return messageForProblem(error);
  }

  return "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.";
}

export async function grantEditorAction(
  _previous: SharingFormState,
  formData: FormData,
): Promise<SharingFormState> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  const userId = String(formData.get("userId") ?? "");
  const path = `/plan/${planId}/sharing`;

  if (planId === "" || userId === "") {
    return {
      ...initialSharingFormState,
      error: "Chọn một thành viên hợp lệ trước khi cấp quyền.",
    };
  }

  let created = false;

  try {
    created = (await grantPlanEditor(token, planId, userId)).created;
  } catch (error) {
    return { ...initialSharingFormState, error: failure(error) };
  }

  revalidatePath(path);
  revalidatePath(`/plan/${planId}/review`);

  return {
    ...initialSharingFormState,
    message: created
      ? "Đã cấp quyền chỉnh sửa cho thành viên này."
      : "Thành viên này đã có quyền chỉnh sửa.",
  };
}

export async function revokeEditorAction(
  _previous: SharingFormState,
  formData: FormData,
): Promise<SharingFormState> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  const userId = String(formData.get("userId") ?? "");
  const path = `/plan/${planId}/sharing`;

  if (planId === "" || userId === "") {
    return {
      ...initialSharingFormState,
      error: "Thành viên cần thu hồi quyền không hợp lệ.",
    };
  }

  try {
    await revokePlanEditor(token, planId, userId);
  } catch (error) {
    return { ...initialSharingFormState, error: failure(error) };
  }

  // The next draft request re-checks the database; revoking here is not a
  // client-side flag. Revalidation only refreshes what this owner sees.
  revalidatePath(path);
  revalidatePath(`/plan/${planId}/review`);

  return {
    ...initialSharingFormState,
    message: "Đã thu hồi quyền. Quyền mới hết hiệu lực từ yêu cầu tiếp theo.",
  };
}
