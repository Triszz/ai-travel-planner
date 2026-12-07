import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { NewInvite, StoredInvite } from './invite.js';
import type { InviteStore } from './invite.store.js';

function toInvite(row: StoredInvite): StoredInvite {
  return {
    id: row.id,
    groupId: row.groupId,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export class PrismaInviteStore implements InviteStore {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(input: NewInvite): Promise<StoredInvite> {
    return toInvite(
      await this.clientSource().groupInvite.create({
        data: {
          groupId: input.groupId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
        },
      }),
    );
  }

  async findById(inviteId: string): Promise<StoredInvite | null> {
    const row = await this.clientSource().groupInvite.findUnique({
      where: { id: inviteId },
    });

    return row ? toInvite(row) : null;
  }

  async findByTokenHash(tokenHash: string): Promise<StoredInvite | null> {
    const row = await this.clientSource().groupInvite.findUnique({
      where: { tokenHash },
    });

    return row ? toInvite(row) : null;
  }

  async revoke(inviteId: string, at: Date): Promise<void> {
    // Only an invite that is not revoked yet is changed, so the first
    // revocation time is kept.
    await this.clientSource().groupInvite.updateMany({
      where: { id: inviteId, revokedAt: null },
      data: { revokedAt: at },
    });
  }
}
