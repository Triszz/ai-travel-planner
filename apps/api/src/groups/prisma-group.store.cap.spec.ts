import { describe, expect, it, vi } from 'vitest';

import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaGroupStore } from './prisma-group.store.js';

const joined = new Date('2026-12-09T01:00:00.000Z');

function createStore(client: Record<string, unknown>) {
  const source = vi.fn(() => client as unknown as PrismaClient);

  return new PrismaGroupStore(source);
}

describe('PrismaGroupStore.setMemberCap (without a database)', () => {
  it('PGC-01: updates one row, found by group and user, and only the cap', async () => {
    const update = vi.fn().mockResolvedValue({
      userId: 'u1',
      role: 'member',
      status: 'active',
      spendingCapVnd: 150_000,
      joinedAt: joined,
    });
    const store = createStore({ groupMember: { update } });

    const member = await store.setMemberCap('g1', 'u1', 150_000);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].where).toEqual({
      groupId_userId: { groupId: 'g1', userId: 'u1' },
    });
    expect(update.mock.calls[0][0].data).toEqual({ spendingCapVnd: 150_000 });
    expect(member).toEqual({
      userId: 'u1',
      role: 'member',
      status: 'active',
      spendingCapVnd: 150_000,
      joinedAt: joined,
    });
  });

  it('PGC-02: null is sent as null (clears the cap), 0 as 0', async () => {
    const update = vi.fn().mockResolvedValue({
      userId: 'u1',
      role: 'member',
      status: 'active',
      spendingCapVnd: null,
      joinedAt: joined,
    });
    const store = createStore({ groupMember: { update } });

    await store.setMemberCap('g1', 'u1', null);
    await store.setMemberCap('g1', 'u1', 0);

    expect(update.mock.calls[0][0].data).toEqual({ spendingCapVnd: null });
    expect(update.mock.calls[1][0].data).toEqual({ spendingCapVnd: 0 });
  });
});
