export type MemberRole = 'owner' | 'member';
export type MemberStatus = 'active' | 'inactive';

/** The largest amount of VND accepted anywhere in a group (1 billion). */
export const MAX_AMOUNT_VND = 1_000_000_000;

export interface StoredMember {
  userId: string;
  role: MemberRole;
  status: MemberStatus;
  /** Integer VND, or null when the member has not set a cap. */
  spendingCapVnd: number | null;
  joinedAt: Date;
}

export interface StoredGroup {
  id: string;
  name: string;
  totalBudgetVnd: number;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
  /** Oldest member first (the owner), then by user id. */
  members: StoredMember[];
}

export interface NewGroup {
  name: string;
  totalBudgetVnd: number;
  ownerId: string;
}
