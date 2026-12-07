import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { MemberStatus, NewGroup, StoredGroup } from './group.js';
import type { GroupStore } from './group.store.js';

export class PrismaGroupStore implements GroupStore {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(_input: NewGroup): Promise<StoredGroup> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async findById(_groupId: string): Promise<StoredGroup | null> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async updateTotal(
    _groupId: string,
    _totalBudgetVnd: number,
  ): Promise<StoredGroup> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async setMemberStatus(
    _groupId: string,
    _userId: string,
    _status: MemberStatus,
  ): Promise<void> {
    void this.clientSource;
    throw new Error('not implemented');
  }
}
