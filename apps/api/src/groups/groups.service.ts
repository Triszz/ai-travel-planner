import type { UserDirectory } from '../auth/users/user-directory.js';
import type { GroupStore } from './group.store.js';
import type { CreateGroupInput } from './groups.validation.js';

export interface GroupView {
  id: string;
  name: string;
  totalBudgetVnd: number;
  ownerId: string;
  members: Array<{
    userId: string;
    displayName: string;
    role: string;
    status: string;
    spendingCapVnd: number | null;
  }>;
}

export interface GroupsServiceDependencies {
  groups: GroupStore;
  users: UserDirectory;
}

export class GroupsService {
  constructor(private readonly dependencies: GroupsServiceDependencies) {}

  async create(_userId: string, _input: CreateGroupInput): Promise<GroupView> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async get(_userId: string, _groupId: string): Promise<GroupView> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async updateTotal(
    _userId: string,
    _groupId: string,
    _body: unknown,
  ): Promise<GroupView> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async leave(
    _userId: string,
    _groupId: string,
    _options: { hasBody: boolean },
  ): Promise<void> {
    void this.dependencies;
    throw new Error('not implemented');
  }
}
