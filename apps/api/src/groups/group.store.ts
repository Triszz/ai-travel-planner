import type {
  MemberStatus,
  NewGroup,
  StoredGroup,
  StoredMember,
} from './group.js';

export const GROUP_STORE = Symbol('GROUP_STORE');

/**
 * Storage of groups and their members.
 *
 * Not to be confused with the read-only `GroupRepository` of the plans module
 * (PA#2), which Save still uses until Milestone 5.
 */
export interface GroupStore {
  /** Creates the group and its first member, the owner (active, no cap), as one step. */
  create(input: NewGroup): Promise<StoredGroup>;

  findById(groupId: string): Promise<StoredGroup | null>;

  /**
   * Every group the user is an ACTIVE member of, oldest membership first,
   * then by group id. The group is returned whole, member rows included, so
   * the caller can read its own role and cap from it.
   */
  findActiveByMember(userId: string): Promise<StoredGroup[]>;

  /** The group must exist. */
  updateTotal(groupId: string, totalBudgetVnd: number): Promise<StoredGroup>;

  /** The member must exist. Role and cap are left untouched. */
  setMemberStatus(
    groupId: string,
    userId: string,
    status: MemberStatus,
  ): Promise<void>;

  /**
   * Sets (or, with `null`, clears) one member's cap. Role and status are left
   * untouched. The member must exist. Who may call this is decided by the
   * service, never by the store.
   */
  setMemberCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<StoredMember>;

  /**
   * Makes the user an active member of the group: a new member (role
   * `member`, no cap), or a member who left becomes active again with the
   * same role and cap. An active member is returned unchanged, so doing this
   * twice, even at the same time, leaves one member. The group must exist.
   */
  joinGroup(groupId: string, userId: string): Promise<StoredMember>;

  /**
   * Joins the group through an invite, but only while that invite is still
   * valid, as one atomic step.
   *
   * The invite row is locked for the duration, so a concurrent revocation
   * either waits for this join or is seen by it: once a revocation has
   * committed, no join can follow from the same invite. Returns `null` when
   * the invite is unknown, revoked or expired, or when it belongs to another
   * group; the caller then answers the uniform `404`.
   */
  joinGroupThroughInvite(
    inviteId: string,
    groupId: string,
    userId: string,
    now: Date,
  ): Promise<StoredMember | null>;
}
