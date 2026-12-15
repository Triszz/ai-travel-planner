import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { UserDirectory } from '../auth/users/user-directory.js';
import type { StoredGroup } from './group.js';
import type { GroupStore } from './group.store.js';
import {
  invalidBody,
  parseCapBody,
  parseUpdateGroupBody,
  type CreateGroupInput,
} from './groups.validation.js';
import { requireActiveMember } from './membership.js';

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

export type MemberView = GroupView['members'][number];

/**
 * One group in the caller's own list.
 *
 * It is the group view plus what only the caller can see about themself in it:
 * their role and their own cap. The other members are not repeated here; the
 * group detail is the one place that shows them.
 */
export interface GroupListItemView {
  id: string;
  name: string;
  totalBudgetVnd: number;
  ownerId: string;
  /**
   * The caller's own user id, from their own member row. It is the only id the
   * page can address the caller's cap with, since the token is http-only and
   * never decoded in the browser.
   */
  userId: string;
  /** The caller's role in this group, read from their own member row. */
  memberRole: string;
  /** The caller's own cap, `null` when they have not set one. */
  spendingCapVnd: number | null;
  /** How many ACTIVE members the group has. */
  activeMemberCount: number;
}

export interface GroupsServiceDependencies {
  groups: GroupStore;
  users: UserDirectory;
}

const UNKNOWN_DISPLAY_NAME = 'Unknown user';

function ownerOnly(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 403,
    type: 'owner-only',
    code: 'OWNER_ONLY',
    title: 'Forbidden',
    detail: 'Only the owner of the group can do this.',
  });
}

function capForbidden(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 403,
    type: 'cap-forbidden',
    code: 'CAP_FORBIDDEN',
    title: 'Forbidden',
    detail: 'A spending cap can only be changed by the member it belongs to.',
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
    const { group } = await requireActiveMember(
      this.dependencies.groups,
      userId,
      groupId,
    );

    return this.toView(group);
  }

  /**
   * The caller's own groups.
   *
   * The identity comes from the session, never from a query parameter, and the
   * store filters on an ACTIVE membership row: a group the caller left, or was
   * removed from, is simply not in the answer. Nothing about another user is
   * returned here beyond the owner id the group detail already shows.
   */
  async list(userId: string): Promise<GroupListItemView[]> {
    const groups = await this.dependencies.groups.findActiveByMember(userId);

    return groups.flatMap((group) => {
      const member = group.members.find(
        (candidate) =>
          candidate.userId === userId && candidate.status === 'active',
      );

      // The store already filtered on it; skipping instead of asserting keeps
      // a member that vanished between the two steps out of the answer.
      if (!member) {
        return [];
      }

      return [
        {
          id: group.id,
          name: group.name,
          totalBudgetVnd: group.totalBudgetVnd,
          ownerId: group.ownerId,
          userId: member.userId,
          memberRole: member.role,
          spendingCapVnd: member.spendingCapVnd,
          activeMemberCount: group.members.filter(
            (candidate) => candidate.status === 'active',
          ).length,
        },
      ];
    });
  }

  /** Order of checks: member (404), owner (403), then the body (400). */
  async updateTotal(
    userId: string,
    groupId: string,
    body: unknown,
  ): Promise<GroupView> {
    const { member } = await requireActiveMember(
      this.dependencies.groups,
      userId,
      groupId,
    );

    if (member.role !== 'owner') {
      throw ownerOnly();
    }

    const { totalBudgetVnd } = parseUpdateGroupBody(body);

    return this.toView(
      await this.dependencies.groups.updateTotal(groupId, totalBudgetVnd),
    );
  }

  /**
   * A member sets their OWN cap. Order of checks: member (404), the path user
   * is the caller (403), then the body (400). Nobody, the owner included, can
   * set another member's cap.
   */
  async setMemberCap(
    callerUserId: string,
    groupId: string,
    targetUserId: string,
    body: unknown,
  ): Promise<MemberView> {
    await requireActiveMember(this.dependencies.groups, callerUserId, groupId);

    if (targetUserId !== callerUserId) {
      throw capForbidden();
    }

    const { spendingCapVnd } = parseCapBody(body);
    const member = await this.dependencies.groups.setMemberCap(
      groupId,
      callerUserId,
      spendingCapVnd,
    );
    const [user] = await this.dependencies.users.findByIds([member.userId]);

    return {
      userId: member.userId,
      displayName: user?.displayName ?? UNKNOWN_DISPLAY_NAME,
      role: member.role,
      status: member.status,
      spendingCapVnd: member.spendingCapVnd,
    };
  }

  /** Order of checks: member (404), body (400), owner (409). */
  async leave(
    userId: string,
    groupId: string,
    options: { hasBody: boolean },
  ): Promise<void> {
    const { member } = await requireActiveMember(
      this.dependencies.groups,
      userId,
      groupId,
    );

    if (options.hasBody) {
      throw invalidBody('This request must not have a body.');
    }

    if (member.role === 'owner') {
      throw ownerMustTransfer();
    }

    await this.dependencies.groups.setMemberStatus(groupId, userId, 'inactive');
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
