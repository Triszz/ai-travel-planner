import { createHash } from 'node:crypto';

/** An invite link is valid for 7 days. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredInvite {
  id: string;
  groupId: string;
  /** SHA-256 of the token, hex. The token itself is never stored. */
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface NewInvite {
  groupId: string;
  tokenHash: string;
  expiresAt: Date;
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
