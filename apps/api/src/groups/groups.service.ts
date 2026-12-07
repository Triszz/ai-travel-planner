import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { UserDirectory } from '../auth/users/user-directory.js';
import type { StoredGroup, StoredMember } from './group.js';
import type { GroupStore } from './group.store.js';
import {
  invalidBody,
  isGroupId,
  parseUpdateGroupBody,
  type CreateGroupInput,
} from './groups.validation.js';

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

const UNKNOWN_DISPLAY_NAME = 'Unknown user';

export function groupNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'group-not-found',
    code: 'GROUP_NOT_FOUND',
    title: 'Not Found',
    detail: 'The group does not exist or you are not an active member of it.',
  });
}

function ownerOnly(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 403,
    type: 'owner-only',
    code: 'OWNER_ONLY',
    title: 'Forbidden',
    detail: 'Only the owner of the group can do this.',
  });
}

function ownerMustTransfer(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 409,
    type: 'owner-must-transfer',
    code: 'OWNER_MUST_TRANSFER',
    title: 'Conflict',
    detail:
      'The owner cannot leave the group. Transferring ownership is not available yet.',
  });
}

export class GroupsService {
  constructor(private readonly dependencies: GroupsServiceDependencies) {}

  async create(userId: string, input: CreateGroupInput): Promise<GroupView> {
    const group = await this.dependencies.groups.create({
      name: input.name,
      totalBudgetVnd: input.totalBudgetVnd,
      ownerId: userId,
    });

    return this.toView(group);
  }

  async get(userId: string, groupId: string): Promise<GroupView> {
    const { group } = await this.requireActiveMember(userId, groupId);

    return this.toView(group);
  }

  /** Order of checks: member (404), owner (403), then the body (400). */
  async updateTotal(
    userId: string,
    groupId: string,
    body: unknown,
  ): Promise<GroupView> {
    const { member } = await this.requireActiveMember(userId, groupId);

    if (member.role !== 'owner') {
      throw ownerOnly();
    }

    const { totalBudgetVnd } = parseUpdateGroupBody(body);

    return this.toView(
      await this.dependencies.groups.updateTotal(groupId, totalBudgetVnd),
    );
  }

  /** Order of checks: member (404), body (400), owner (409). */
  async leave(
    userId: string,
    groupId: string,
    options: { hasBody: boolean },
  ): Promise<void> {
    const { member } = await this.requireActiveMember(userId, groupId);

    if (options.hasBody) {
      throw invalidBody('This request must not have a body.');
    }

    if (member.role === 'owner') {
      throw ownerMustTransfer();
    }

    await this.dependencies.groups.setMemberStatus(groupId, userId, 'inactive');
  }

  /** Anyone who is not an active member learns nothing: always the same 404. */
  private async requireActiveMember(
    userId: string,
    groupId: string,
  ): Promise<{ group: StoredGroup; member: StoredMember }> {
    if (!isGroupId(groupId)) {
      throw groupNotFound();
    }

    const group = await this.dependencies.groups.findById(groupId);
    const member = group?.members.find(
      (candidate) =>
        candidate.userId === userId && candidate.status === 'active',
    );

    if (!group || !member) {
      throw groupNotFound();
    }

    return { group, member };
  }

  private async toView(group: StoredGroup): Promise<GroupView> {
    const users = await this.dependencies.users.findByIds(
      group.members.map((member) => member.userId),
    );
    const names = new Map(users.map((user) => [user.id, user.displayName]));

    return {
      id: group.id,
      name: group.name,
      totalBudgetVnd: group.totalBudgetVnd,
      ownerId: group.ownerId,
      members: group.members.map((member) => ({
        userId: member.userId,
        displayName: names.get(member.userId) ?? UNKNOWN_DISPLAY_NAME,
        role: member.role,
        status: member.status,
        spendingCapVnd: member.spendingCapVnd,
      })),
    };
  }
}
