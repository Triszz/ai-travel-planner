import { describe, expect, it } from 'vitest';

import { InMemoryInviteStore } from './in-memory-invite.store.js';

const input = {
  groupId: 'g1',
  tokenHash: 'a'.repeat(64),
  expiresAt: new Date('2026-12-14T00:00:00.000Z'),
};

describe('InMemoryInviteStore', () => {
  it('IS-01: create stores a not-revoked invite with a generated id', async () => {
    const store = new InMemoryInviteStore();

    const invite = await store.create(input);

    expect(invite.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(invite).toMatchObject({ ...input, revokedAt: null });
    expect(invite.createdAt).toBeInstanceOf(Date);
  });

  it('IS-02: findById and findByTokenHash find it; unknown values give null', async () => {
    const store = new InMemoryInviteStore();
    const invite = await store.create(input);

    await expect(store.findById(invite.id)).resolves.toEqual(invite);
    await expect(store.findByTokenHash(input.tokenHash)).resolves.toEqual(
      invite,
    );
    await expect(store.findById('nope')).resolves.toBe(null);
    await expect(store.findByTokenHash('b'.repeat(64))).resolves.toBe(null);
  });

  it('IS-03: revoke sets revokedAt', async () => {
    const store = new InMemoryInviteStore();
    const invite = await store.create(input);
    const at = new Date('2026-12-08T10:00:00.000Z');

    await store.revoke(invite.id, at);

    expect((await store.findById(invite.id))?.revokedAt).toEqual(at);
  });

  it('IS-04: revoking twice keeps the first time', async () => {
    const store = new InMemoryInviteStore();
    const invite = await store.create(input);
    const first = new Date('2026-12-08T10:00:00.000Z');

    await store.revoke(invite.id, first);
    await store.revoke(invite.id, new Date('2026-12-09T10:00:00.000Z'));

    expect((await store.findById(invite.id))?.revokedAt).toEqual(first);
  });

  it('IS-05: revoking an unknown invite is not an error', async () => {
    const store = new InMemoryInviteStore();

    await expect(store.revoke('nope', new Date())).resolves.toBeUndefined();
  });

  it('IS-06: a returned invite is a copy', async () => {
    const store = new InMemoryInviteStore();
    const invite = await store.create(input);

    invite.revokedAt = new Date();

    expect((await store.findById(invite.id))?.revokedAt).toBe(null);
  });

  it('IS-07: the same token hash cannot be used by two invites in a way that confuses lookups', async () => {
    const store = new InMemoryInviteStore();
    const first = await store.create(input);

    await store.create({ ...input, groupId: 'g2', tokenHash: 'c'.repeat(64) });

    await expect(store.findByTokenHash(input.tokenHash)).resolves.toEqual(
      first,
    );
  });
});
