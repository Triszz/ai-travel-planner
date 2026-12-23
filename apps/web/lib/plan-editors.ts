/**
 * Pure helpers for the owner's per-plan sharing panel.
 *
 * Keeping the eligibility rule here makes it testable without a browser and
 * keeps the panel from offering a grant the API must refuse. It is a UI
 * convenience only: the API re-checks the session, ownership, plan state and
 * current group membership on every grant or revoke request.
 */

export interface SharingMember {
  readonly userId: string;
  readonly displayName: string;
  readonly status: string;
}

export interface SharingFormState {
  readonly message: string | null;
  readonly error: string | null;
}

export const initialSharingFormState: SharingFormState = {
  message: null,
  error: null,
};

/** Active group members, excluding the owner, sorted without email addresses. */
export function eligibleEditors(
  members: readonly SharingMember[],
  ownerUserId: string,
): SharingMember[] {
  const seen = new Set<string>();

  return members
    .filter((member) => {
      if (
        member.status !== "active" ||
        member.userId === ownerUserId ||
        member.userId.trim() === "" ||
        seen.has(member.userId)
      ) {
        return false;
      }

      seen.add(member.userId);

      return true;
    })
    .sort((left, right) =>
      left.displayName.localeCompare(right.displayName, "vi"),
    );
}

/** Whether a member id is exactly one of the currently eligible members. */
export function isEligibleEditor(
  members: readonly SharingMember[],
  ownerUserId: string,
  userId: string,
): boolean {
  return eligibleEditors(members, ownerUserId).some(
    (member) => member.userId === userId,
  );
}
