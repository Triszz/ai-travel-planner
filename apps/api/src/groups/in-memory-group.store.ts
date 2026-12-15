import { randomUUID } from 'node:crypto';

import type {
  MemberRole,
  MemberStatus,
  NewGroup,
  StoredGroup,
  StoredMember,
} from './group.js';
import type { GroupStore } from './group.store.js';
import type { InMemoryInviteStore } from './in-memory-invite.store.js';

export interface SeedMember {
  userId: string;
  role?: MemberRole;
  status?: MemberStatus;
  spendingCapVnd?: number | null;
}

export class InMemoryGroupStore implements GroupStore {
  private readonly groups = new Map<string, StoredGroup>();

  async create(input: NewGroup): Promise<StoredGroup> {
    const now = new Date();
    const group: StoredGroup = {
      id: randomUUID(),
      name: input.name,
      totalBudgetVnd: input.totalBudgetVnd,
      ownerId: input.ownerId,
      createdAt: now,
      updatedAt: now,
      members: [
        {
          userId: input.ownerId,
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
          joinedAt: now,
        },
      ],
    };

    this.groups.set(group.id, group);

    return structuredClone(group);
  }

  async findById(groupId: string): Promise<StoredGroup | null> {
    const group = this.groups.get(groupId);

    return group ? structuredClone(group) : null;
  }

  /** Every group the user is an active member of, by group id (same order as Prisma). */
  async findActiveByMember(userId: string): Promise<StoredGroup[]> {
    return [...this.groups.values()]
      .filter((group) =>
        group.members.some(
          (member) => member.userId === userId && member.status === 'active',
        ),
      )
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((group) => structuredClone(group));
  }

  async updateTotal(
    groupId: string,
    totalBudgetVnd: number,
  ): Promise<StoredGroup> {
    const group = this.require(groupId);

    group.totalBudgetVnd = totalBudgetVnd;
    group.updatedAt = new Date();

    return structuredClone(group);
  }

  async setMemberStatus(
    groupId: string,
    userId: string,
    status: MemberStatus,
  ): Promise<void> {
    const member = this.require(groupId).members.find(
      (candidate) => candidate.userId === userId,
    );

    if (!member) {
      throw new Error(`Member ${userId} is not in group ${groupId}`);
    }

    member.status = status;
  }

  async setMemberCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<StoredMember> {
    const member = this.require(groupId).members.find(
      (candidate) => candidate.userId === userId,
    );

    if (!member) {
      throw new Error(`Member ${userId} is not in group ${groupId}`);
    }

    member.spendingCapVnd = spendingCapVnd;

    return structuredClone(member);
  }

  async joinGroup(groupId: string, userId: string): Promise<StoredMember> {
    const group = this.require(groupId);
    let member = group.members.find((candidate) => candidate.userId === userId);

    if (member) {
      member.status = 'active';
    } else {
      member = {
        userId,
        role: 'member',
        status: 'active',
        spendingCapVnd: null,
        joinedAt: new Date(),
      };
      group.members.push(member);
    }

    return structuredClone(member);
  }

  /**
   * The in-memory twin of the Prisma implementation: the invite check and the
   * join happen without an `await` in between, so nothing can interleave.
   * The invite store is shared with this store in the tests.
   */
  invites: InMemoryInviteStore | null = null;

  async joinGroupThroughInvite(
    inviteId: string,
    groupId: string,
    userId: string,
    now: Date,
  ): Promise<StoredMember | null> {
    const invite = this.invites?.peek(inviteId) ?? null;

    if (
      !invite ||
      invite.groupId !== groupId ||
      invite.revokedAt !== null ||
      now.getTime() >= invite.expiresAt.getTime()
    ) {
      return null;
    }

    return this.joinGroup(groupId, userId);
  }

  /**
   * FOR TESTS ONLY. Adds a member directly, the way a later "join" step will,
   * so tests can build groups with several members and inactive members.
   */
  seedMember(groupId: string, member: SeedMember): void {
    this.require(groupId).members.push({
      userId: member.userId,
      role: member.role ?? 'member',
      status: member.status ?? 'active',
      spendingCapVnd: member.spendingCapVnd ?? null,
      joinedAt: new Date(),
    });
  }

  /**
   * FOR TESTS ONLY. Creates a group with a chosen id, so a test can name the
   * group it seeds instead of the random id `create` generates.
   */
  seedGroup(
    groupId: string,
    input: { totalBudgetVnd: number; ownerId: string; name?: string },
  ): void {
    const now = new Date();

    this.groups.set(groupId, {
      id: groupId,
      name: input.name ?? `Group ${groupId}`,
      totalBudgetVnd: input.totalBudgetVnd,
      ownerId: input.ownerId,
      createdAt: now,
      updatedAt: now,
      members: [],
    });
  }

  /** FOR TESTS ONLY. Removes a group, as if it had never existed. */
  removeGroup(groupId: string): void {
    this.groups.delete(groupId);
  }

  /** FOR TESTS ONLY. Removes one member from a group. */
  removeMember(groupId: string, userId: string): void {
    const group = this.groups.get(groupId);

    if (!group) {
      return;
    }

    group.members = group.members.filter((member) => member.userId !== userId);
  }

  /** FOR TESTS ONLY. How many groups exist. */
  get size(): number {
    return this.groups.size;
  }

  private require(groupId: string): StoredGroup {
    const group = this.groups.get(groupId);

    if (!group) {
      throw new Error(`Group ${groupId} does not exist`);
    }

    return group;
  }
}
