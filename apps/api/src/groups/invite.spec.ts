import { describe, expect, it } from 'vitest';

import { hashInviteToken, INVITE_TTL_MS } from './invite.js';

describe('invite helpers', () => {
  it('INVH-01: an invite is valid for exactly 7 days', () => {
    expect(INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('INVH-02: the hash is 64 hex characters (SHA-256) and never the token itself', () => {
    const hash = hashInviteToken('a-secret-token');

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('a-secret-token');
  });

  it('INVH-03: the same token always has the same hash, another token another hash', () => {
    expect(hashInviteToken('token-1')).toBe(hashInviteToken('token-1'));
    expect(hashInviteToken('token-1')).not.toBe(hashInviteToken('token-2'));
  });

  it('INVH-04: matches a known SHA-256 value', () => {
    expect(hashInviteToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
