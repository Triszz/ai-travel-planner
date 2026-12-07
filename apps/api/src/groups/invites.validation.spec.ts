import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { isInviteId, isInviteToken } from './invites.validation.js';

describe('isInviteToken', () => {
  it('IVV-01: accepts a real token (32 random bytes, base64url)', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(isInviteToken(randomBytes(32).toString('base64url'))).toBe(true);
    }
  });

  it.each([
    ['empty', ''],
    ['too short', 'a'.repeat(42)],
    ['too long', 'a'.repeat(44)],
    ['with padding', `${'a'.repeat(42)}=`],
    ['with a slash', `${'a'.repeat(42)}/`],
    ['with a plus', `${'a'.repeat(42)}+`],
    ['with a space', `${'a'.repeat(42)} `],
    ['a path trick', '../../etc/passwd'],
    ['a UUID', '550e8400-e29b-41d4-a716-446655440000'],
  ])('IVV-02: rejects a token that is %s', (_label, value) => {
    expect(isInviteToken(value)).toBe(false);
  });
});

describe('isInviteId', () => {
  it('IVV-03: accepts a UUID and rejects anything else', () => {
    expect(isInviteId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isInviteId('not-a-uuid')).toBe(false);
    expect(isInviteId('')).toBe(false);
  });
});
