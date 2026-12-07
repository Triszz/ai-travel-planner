import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { NewInvite, StoredInvite } from './invite.js';
import type { InviteStore } from './invite.store.js';

export class PrismaInviteStore implements InviteStore {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(_input: NewInvite): Promise<StoredInvite> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async findById(_inviteId: string): Promise<StoredInvite | null> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async findByTokenHash(_tokenHash: string): Promise<StoredInvite | null> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async revoke(_inviteId: string, _at: Date): Promise<void> {
    void this.clientSource;
    throw new Error('not implemented');
  }
}
