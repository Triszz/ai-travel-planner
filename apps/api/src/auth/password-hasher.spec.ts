import { describe, expect, it } from 'vitest';

import { hashPassword, verifyPassword } from './password-hasher.js';

describe('password hasher (scrypt)', () => {
  it('HASH-01: stores salt and hash as hex, never the password', async () => {
    const stored = await hashPassword('correct horse battery');

    expect(stored).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(stored).not.toContain('correct horse battery');
  });

  it('HASH-02: the same password hashes differently each time (random salt)', async () => {
    const first = await hashPassword('same-password-1');
    const second = await hashPassword('same-password-1');

    expect(first).not.toBe(second);
  });

  it('HASH-03: accepts the right password', async () => {
    const stored = await hashPassword('right-password');

    await expect(verifyPassword('right-password', stored)).resolves.toBe(true);
  });

  it('HASH-04: rejects a wrong password', async () => {
    const stored = await hashPassword('right-password');

    await expect(verifyPassword('wrong-password', stored)).resolves.toBe(false);
  });

  it('HASH-05: is case sensitive and does not trim', async () => {
    const stored = await hashPassword('Right-Password');

    await expect(verifyPassword('right-password', stored)).resolves.toBe(false);
    await expect(verifyPassword(' Right-Password', stored)).resolves.toBe(
      false,
    );
  });

  it('HASH-06: handles non-ASCII passwords', async () => {
    const stored = await hashPassword('mật-khẩu-Cần-Thơ-🚲');

    await expect(verifyPassword('mật-khẩu-Cần-Thơ-🚲', stored)).resolves.toBe(
      true,
    );
  });

  it('HASH-08: the same Vietnamese password typed in composed or decomposed form matches', async () => {
    const composed = 'mật-khẩu-Cần-Thơ'.normalize('NFC');
    const decomposed = 'mật-khẩu-Cần-Thơ'.normalize('NFD');
    const stored = await hashPassword(composed);

    expect(composed).not.toBe(decomposed);
    await expect(verifyPassword(decomposed, stored)).resolves.toBe(true);
  });

  it.each([
    ['an empty string', ''],
    ['no separator', 'abcdef'],
    ['non-hex parts', 'zz:zz'],
    ['an empty hash', 'aabb:'],
    ['too many parts', 'aa:bb:cc'],
  ])(
    'HASH-07: a malformed stored value (%s) is false, never a throw',
    async (_name, stored) => {
      await expect(verifyPassword('any-password', stored)).resolves.toBe(false);
    },
  );
});
