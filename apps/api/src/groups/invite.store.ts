import type { NewInvite, StoredInvite } from './invite.js';

export const INVITE_STORE = Symbol('INVITE_STORE');

export interface InviteStore {
  create(input: NewInvite): Promise<StoredInvite>;

  findById(inviteId: string): Promise<StoredInvite | null>;

  findByTokenHash(tokenHash: string): Promise<StoredInvite | null>;

  /** Sets `revokedAt`. Revoking an invite that is already revoked changes nothing. */
  revoke(inviteId: string, at: Date): Promise<void>;
}
