import { randomUUID } from 'node:crypto';

import type { NewInvite, StoredInvite } from './invite.js';
import type { InviteStore } from './invite.store.js';

export class InMemoryInviteStore implements InviteStore {
  private readonly invites = new Map<string, StoredInvite>();

  async create(input: NewInvite): Promise<StoredInvite> {
    const invite: StoredInvite = {
      id: randomUUID(),
      groupId: input.groupId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: new Date(),
    };

    this.invites.set(invite.id, invite);

    return structuredClone(invite);
  }

  async findById(inviteId: string): Promise<StoredInvite | null> {
    const invite = this.invites.get(inviteId);

    return invite ? structuredClone(invite) : null;
  }

  async findByTokenHash(tokenHash: string): Promise<StoredInvite | null> {
    for (const invite of this.invites.values()) {
      if (invite.tokenHash === tokenHash) {
        return structuredClone(invite);
      }
    }

    return null;
  }

  async revoke(inviteId: string, at: Date): Promise<void> {
    const invite = this.invites.get(inviteId);

    if (invite && invite.revokedAt === null) {
      invite.revokedAt = at;
    }
  }

  /** FOR TESTS ONLY. The stored invite, without copying it into the caller. */
  peek(inviteId: string): StoredInvite | null {
    return this.invites.get(inviteId) ?? null;
  }

  /** FOR TESTS ONLY. Everything that is stored, to check what is (not) kept. */
  all(): StoredInvite[] {
    return [...this.invites.values()].map((invite) => structuredClone(invite));
  }
}
