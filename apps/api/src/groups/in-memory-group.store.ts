import type {
  MemberRole,
  MemberStatus,
  NewGroup,
  StoredGroup,
} from './group.js';
import type { GroupStore } from './group.store.js';

export interface SeedMember {
  userId: string;
  role?: MemberRole;
  status?: MemberStatus;
  spendingCapVnd?: number | null;
}

export class InMemoryGroupStore implements GroupStore {
  async create(_input: NewGroup): Promise<StoredGroup> {
    throw new Error('not implemented');
  }

  async findById(_groupId: string): Promise<StoredGroup | null> {
    throw new Error('not implemented');
  }

  async updateTotal(
    _groupId: string,
    _totalBudgetVnd: number,
  ): Promise<StoredGroup> {
    throw new Error('not implemented');
  }

  async setMemberStatus(
    _groupId: string,
    _userId: string,
    _status: MemberStatus,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  /** FOR TESTS ONLY. Adds a member directly, so tests can build groups with several members. */
  seedMember(_groupId: string, _member: SeedMember): void {
    throw new Error('not implemented');
  }

  /** FOR TESTS ONLY. How many groups exist. */
  get size(): number {
    throw new Error('not implemented');
  }
}
