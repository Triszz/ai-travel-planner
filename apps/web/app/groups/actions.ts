"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  acceptInvite,
  ApiError,
  createGroup,
  createInvite,
  NetworkError,
  setMemberCap,
} from "../../lib/api";
import { clearActiveGroupId, setActiveGroupId } from "../../lib/active-group";
import { inviteTokenFrom } from "../../lib/group-selection";
import { messageForProblem } from "../../lib/problems";
import { getAccessToken } from "../../lib/session";
import { isValidUuid } from "../../lib/validation";
import { initialGroupFormState, validateGroupForm } from "../../lib/group-form";
import type {
  CapFormState,
  GroupFormState,
  GroupFormValues,
  InviteFormState,
} from "../../lib/group-form";
import { initialCapFormState, validateCap } from "../../lib/group-form";

/**
 * The server actions of the group workflow.
 *
 * Every action re-reads the token from the http-only cookie, because an action
 * is reachable by a direct POST and the page that rendered the form is never
 * the authority. None of them sends an identity: the API derives the caller
 * from the token, so a group, a member or a cap always belongs to whoever is
 * signed in.
 */

async function requireToken(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fgroups");
  }

  return token;
}

function failure(error: unknown): string {
  if (error instanceof ApiError) {
    return messageForProblem(error);
  }

  if (error instanceof NetworkError) {
    return "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.";
  }

  throw error;
}

/** Creates a group and makes it the active one. */
export async function createGroupAction(
  _previous: GroupFormState,
  formData: FormData,
): Promise<GroupFormState> {
  const token = await requireToken();
  const values: GroupFormValues = {
    name: String(formData.get("name") ?? ""),
    totalBudgetVnd: String(formData.get("totalBudgetVnd") ?? ""),
  };
  const fieldErrors = validateGroupForm(values);

  if (Object.keys(fieldErrors).length > 0) {
    return { ...initialGroupFormState(values), fieldErrors };
  }

  let groupId: string;

  try {
    const group = await createGroup(token, {
      name: values.name.trim(),
      totalBudgetVnd: Number(values.totalBudgetVnd),
    });

    groupId = group.id;
  } catch (error) {
    return {
      ...initialGroupFormState(values),
      error: failure(error),
    };
  }

  await setActiveGroupId(groupId);
  revalidatePath("/groups");
  redirect(`/groups/${groupId}`);
}

/** Selects one of the caller's groups as the active one. */
export async function selectGroupAction(formData: FormData): Promise<void> {
  await requireToken();

  const groupId = String(formData.get("groupId") ?? "");

  if (isValidUuid(groupId)) {
    await setActiveGroupId(groupId);
  }

  revalidatePath("/groups");
  redirect(`/groups/${groupId}`);
}

/** Forgets the selection, e.g. after it turned out to be stale. */
export async function clearSelectionAction(): Promise<void> {
  await requireToken();
  await clearActiveGroupId();
  revalidatePath("/groups");
  redirect("/groups");
}

/** Joins a group with an invite token or a pasted invite link. */
export async function joinGroupAction(formData: FormData): Promise<void> {
  const token = await requireToken();
  const pasted = String(formData.get("invite") ?? "");
  const inviteToken = inviteTokenFrom(pasted);

  if (inviteToken === "") {
    redirect("/groups/join?error=invalid");
  }

  let groupId: string;

  try {
    const accepted = await acceptInvite(token, inviteToken);

    groupId = accepted.groupId;
  } catch (error) {
    if (error instanceof ApiError) {
      // The API answers one uniform 404 for unknown, expired and revoked;
      // the page says all three rather than pretending to know which.
      redirect(
        `/groups/join?error=${error.status === 404 ? "not-found" : "failed"}`,
      );
    }

    if (error instanceof NetworkError) {
      redirect("/groups/join?error=network");
    }

    throw error;
  }

  await setActiveGroupId(groupId);
  revalidatePath("/groups");
  redirect(`/groups/${groupId}`);
}

/**
 * Creates an invite and shows it once.
 *
 * The token is a secret: it is returned to the page that displays it, and is
 * never put in a redirect URL (which ends up in history and logs).
 */
export async function createInviteAction(
  _previous: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const token = await requireToken();
  const groupId = String(formData.get("groupId") ?? "");

  if (!isValidUuid(groupId)) {
    return { status: "failed", error: "Mã nhóm không hợp lệ." };
  }

  try {
    const invite = await createInvite(token, groupId);

    return {
      status: "created",
      inviteId: invite.inviteId,
      token: invite.token,
      expiresAt: invite.expiresAt,
    };
  } catch (error) {
    return { status: "failed", error: failure(error) };
  }
}

/** Sets the caller's own spending cap; nobody can set another member's. */
export async function setCapAction(
  _previous: CapFormState,
  formData: FormData,
): Promise<CapFormState> {
  const token = await requireToken();
  const groupId = String(formData.get("groupId") ?? "");
  const userId = String(formData.get("userId") ?? "");
  const raw = String(formData.get("spendingCapVnd") ?? "");
  const problem = validateCap(raw);

  if (!isValidUuid(groupId) || !isValidUuid(userId)) {
    return { ...initialCapFormState(raw), error: "Mã nhóm không hợp lệ." };
  }

  if (problem !== null) {
    return { ...initialCapFormState(raw), fieldError: problem };
  }

  try {
    const member = await setMemberCap(
      token,
      groupId,
      userId,
      raw.trim() === "" ? null : Number(raw),
    );

    revalidatePath(`/groups/${groupId}`);

    return {
      ...initialCapFormState(raw),
      saved: true,
      message:
        member.spendingCapVnd === null
          ? "Đã xoá mức chi của bạn."
          : `Đã lưu mức chi của bạn: ${member.spendingCapVnd.toLocaleString("vi-VN")}đ.`,
    };
  } catch (error) {
    return { ...initialCapFormState(raw), error: failure(error) };
  }
}
