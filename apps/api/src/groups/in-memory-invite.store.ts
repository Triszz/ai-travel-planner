import type { NewInvite, StoredInvite } from './invite.js';
import type { InviteStore } from './invite.store.js';

export class InMemoryInviteStore implements InviteStore {
  async create(_input: NewInvite): Promise<StoredInvite> {
    throw new Error('not implemented');
  }

  async findById(_inviteId: string): Promise<StoredInvite | null> {
    throw new Error('not implemented');
  }

  async findByTokenHash(_tokenHash: string): Promise<StoredInvite | null> {
    throw new Error('not implemented');
  }

  async revoke(_inviteId: string, _at: Date): Promise<void> {
    throw new Error('not implemented');
  }

  /** FOR TESTS ONLY. Everything that is stored. */
  all(): StoredInvite[] {
    throw new Error('not implemented');
  }
}
