import type { MemberStatus, NewGroup, StoredGroup } from './group.js';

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

  /** The group must exist. */
  updateTotal(groupId: string, totalBudgetVnd: number): Promise<StoredGroup>;

  /** The member must exist. Role and cap are left untouched. */
  setMemberStatus(
    groupId: string,
    userId: string,
    status: MemberStatus,
  ): Promise<void>;
}
