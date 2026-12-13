export type GroupMemberStatus = 'active' | 'inactive';

export interface GroupMember {
  groupId: string;
  userId: string;
  status: GroupMemberStatus;
  /** Integer VND, or null when the member has not set a cap (0 is a real cap). */
  spendingCapVnd: number | null;
}
