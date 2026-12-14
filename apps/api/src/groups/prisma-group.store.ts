import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type {
  MemberRole,
  MemberStatus,
  NewGroup,
  StoredGroup,
  StoredMember,
} from './group.js';
import type { GroupStore } from './group.store.js';

interface MemberRow {
  userId: string;
  role: string;
  status: string;
  spendingCapVnd: number | null;
  joinedAt: Date;
}

/** Prisma's error code for a violated unique constraint. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION
  );
}

interface GroupRow {
  id: string;
  name: string;
  totalBudgetVnd: number;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
  members: MemberRow[];
}

/** Oldest member first; the owner joins first. Same order as the in-memory store. */
const WITH_MEMBERS = {
  members: { orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] },
} satisfies Prisma.GroupInclude;

function asRole(value: string): MemberRole {
  if (value === 'owner' || value === 'member') {
    return value;
  }

  throw new Error('Unexpected member role in the database');
}

function asStatus(value: string): MemberStatus {
  if (value === 'active' || value === 'inactive') {
    return value;
  }

  throw new Error('Unexpected member status in the database');
}

function toMember(member: MemberRow): StoredMember {
  return {
    userId: member.userId,
    role: asRole(member.role),
    status: asStatus(member.status),
    spendingCapVnd: member.spendingCapVnd,
    joinedAt: member.joinedAt,
  };
}

function toGroup(row: GroupRow): StoredGroup {
  return {
    id: row.id,
    name: row.name,
    totalBudgetVnd: row.totalBudgetVnd,
    ownerId: row.ownerId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    members: row.members.map(toMember),
  };
}

export class PrismaGroupStore implements GroupStore {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(input: NewGroup): Promise<StoredGroup> {
    // One nested write: the group and its owner member are created together
    // or not at all.
    const row = await this.clientSource().group.create({
      data: {
        name: input.name,
        totalBudgetVnd: input.totalBudgetVnd,
        ownerId: input.ownerId,
        members: {
          create: {
            userId: input.ownerId,
            role: 'owner',
            status: 'active',
            spendingCapVnd: null,
          },
        },
      },
      include: WITH_MEMBERS,
    });

    return toGroup(row);
  }

  async findById(groupId: string): Promise<StoredGroup | null> {
    const row = await this.clientSource().group.findUnique({
      where: { id: groupId },
      include: WITH_MEMBERS,
    });

    return row ? toGroup(row) : null;
  }

  async findActiveByMember(userId: string): Promise<StoredGroup[]> {
    // The filter is on the membership row, not on the caller's claim: only an
    // active GroupMember of this user makes a group visible. The order is by
    // group id so the list is stable; the UI shows the name anyway.
    const rows = await this.clientSource().group.findMany({
      where: { members: { some: { userId, status: 'active' } } },
      include: WITH_MEMBERS,
      orderBy: { id: 'asc' },
    });

    return rows.map(toGroup);
  }

  async updateTotal(
    groupId: string,
    totalBudgetVnd: number,
  ): Promise<StoredGroup> {
    const row = await this.clientSource().group.update({
      where: { id: groupId },
      data: { totalBudgetVnd },
      include: WITH_MEMBERS,
    });

    return toGroup(row);
  }

  async setMemberStatus(
    groupId: string,
    userId: string,
    status: MemberStatus,
  ): Promise<void> {
    await this.clientSource().groupMember.update({
      where: { groupId_userId: { groupId, userId } },
      data: { status },
    });
  }

  async setMemberCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<StoredMember> {
    const row = await this.clientSource().groupMember.update({
      where: { groupId_userId: { groupId, userId } },
      data: { spendingCapVnd },
    });

    return toMember(row);
  }

  async joinGroup(groupId: string, userId: string): Promise<StoredMember> {
    const join = () =>
      this.clientSource().groupMember.upsert({
        where: { groupId_userId: { groupId, userId } },
        create: {
          groupId,
          userId,
          role: 'member',
          status: 'active',
          spendingCapVnd: null,
        },
        // A member who left comes back active; role and cap are not touched.
        update: { status: 'active' },
      });

    try {
      return toMember(await join());
    } catch (error) {
      // Two joins at the same moment: the other one created the row first,
      // so this one now only has to reactivate it.
      if (isUniqueViolation(error)) {
        return toMember(await join());
      }

      throw error;
    }
  }

  /**
   * Joins through an invite in ONE transaction.
   *
   * `SELECT ... FOR UPDATE` on the invite row is the serialization point:
   * a concurrent revoke (`UPDATE`) waits for this transaction, and this
   * transaction sees any revocation that committed first. The validity check
   * and the membership write therefore cannot be separated by a revocation,
   * which is what a check-then-act outside a transaction allowed.
   */
  async joinGroupThroughInvite(
    inviteId: string,
    groupId: string,
    userId: string,
    now: Date,
  ): Promise<StoredMember | null> {
    return this.clientSource().$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ groupId: string; revokedAt: Date | null; expiresAt: Date }>
      >`
        SELECT "groupId", "revokedAt", "expiresAt"
        FROM "GroupInvite"
        WHERE id = ${inviteId}
        FOR UPDATE
      `;
      const invite = locked[0];

      if (
        !invite ||
        invite.groupId !== groupId ||
        invite.revokedAt !== null ||
        now.getTime() >= invite.expiresAt.getTime()
      ) {
        return null;
      }

      const row = await tx.groupMember.upsert({
        where: { groupId_userId: { groupId, userId } },
        create: {
          groupId,
          userId,
          role: 'member',
          status: 'active',
          spendingCapVnd: null,
        },
        update: { status: 'active' },
      });

      return toMember(row);
    });
  }
}
