import { describe, expect, it, vi } from 'vitest';

import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaInviteStore } from './prisma-invite.store.js';

const date = new Date('2026-12-07T01:00:00.000Z');
const row = {
  id: 'i1',
  groupId: 'g1',
  tokenHash: 'a'.repeat(64),
  expiresAt: new Date('2026-12-14T01:00:00.000Z'),
  revokedAt: null,
  createdAt: date,
};

function createStore(groupInvite: Record<string, ReturnType<typeof vi.fn>>) {
  const source = vi.fn(() => ({ groupInvite }) as unknown as PrismaClient);

  return { store: new PrismaInviteStore(source), source };
}

describe('PrismaInviteStore (without a database)', () => {
  it('PIS-01: create saves group, hash and expiry only, and returns the stored invite', async () => {
    const create = vi.fn().mockResolvedValue(row);
    const { store } = createStore({ create });

    await expect(
      store.create({
        groupId: 'g1',
        tokenHash: row.tokenHash,
        expiresAt: row.expiresAt,
      }),
    ).resolves.toEqual(row);
    expect(create).toHaveBeenCalledWith({
      data: {
        groupId: 'g1',
        tokenHash: row.tokenHash,
        expiresAt: row.expiresAt,
      },
    });
  });

  it('PIS-02: findById looks up by id; findByTokenHash by the hash; both give null when absent', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(null);
    const { store } = createStore({ findUnique });

    await expect(store.findById('i1')).resolves.toEqual(row);
    await expect(store.findById('i2')).resolves.toBe(null);
    await expect(store.findByTokenHash(row.tokenHash)).resolves.toEqual(row);
    await expect(store.findByTokenHash('z')).resolves.toBe(null);
    expect(findUnique.mock.calls[0][0]).toEqual({ where: { id: 'i1' } });
    expect(findUnique.mock.calls[2][0]).toEqual({
      where: { tokenHash: row.tokenHash },
    });
  });

  it('PIS-03: revoke only touches an invite that is not revoked yet (the first time is kept)', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const { store } = createStore({ updateMany });

    await store.revoke('i1', date);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'i1', revokedAt: null },
      data: { revokedAt: date },
    });
  });

  it('PIS-04: the client is only asked for when a query runs', async () => {
    const { store, source } = createStore({
      findUnique: vi.fn().mockResolvedValue(null),
    });

    expect(source).not.toHaveBeenCalled();

    await store.findById('i1');

    expect(source).toHaveBeenCalledTimes(1);
  });
});
