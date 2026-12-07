import { describe, expect, it, vi } from 'vitest';

import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaGroupStore } from './prisma-group.store.js';

const joined = new Date('2026-12-07T01:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'g1',
    name: 'Trip',
    totalBudgetVnd: 4_000_000,
    ownerId: 'owner-1',
    createdAt: joined,
    updatedAt: joined,
    members: [
      {
        userId: 'owner-1',
        role: 'owner',
        status: 'active',
        spendingCapVnd: null,
        joinedAt: joined,
      },
    ],
    ...overrides,
  };
}

function createStore(client: Record<string, unknown>) {
  const source = vi.fn(() => client as unknown as PrismaClient);

  return { store: new PrismaGroupStore(source), source };
}

describe('PrismaGroupStore (without a database)', () => {
  it('PGS-01: create writes the group and its owner member in ONE nested write', async () => {
    const create = vi.fn().mockResolvedValue(row());
    const { store } = createStore({ group: { create } });

    await store.create({
      name: 'Trip',
      totalBudgetVnd: 4_000_000,
      ownerId: 'owner-1',
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data).toEqual({
      name: 'Trip',
      totalBudgetVnd: 4_000_000,
      ownerId: 'owner-1',
      members: {
        create: {
          userId: 'owner-1',
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
        },
      },
    });
  });

  it('PGS-02: create never sends an id or a date', async () => {
    const create = vi.fn().mockResolvedValue(row());
    const { store } = createStore({ group: { create } });

    await store.create({ name: 'Trip', totalBudgetVnd: 1, ownerId: 'o' });

    expect(Object.keys(create.mock.calls[0][0].data).sort()).toEqual([
      'members',
      'name',
      'ownerId',
      'totalBudgetVnd',
    ]);
  });

  it('PGS-03: results map to the stored shape, with members oldest first', async () => {
    const create = vi.fn().mockResolvedValue(row());
    const { store } = createStore({ group: { create } });

    const group = await store.create({
      name: 'Trip',
      totalBudgetVnd: 4_000_000,
      ownerId: 'owner-1',
    });

    expect(group).toEqual({
      id: 'g1',
      name: 'Trip',
      totalBudgetVnd: 4_000_000,
      ownerId: 'owner-1',
      createdAt: joined,
      updatedAt: joined,
      members: [
        {
          userId: 'owner-1',
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
          joinedAt: joined,
        },
      ],
    });
    expect(create.mock.calls[0][0].include).toEqual({
      members: { orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] },
    });
  });

  it('PGS-04: findById looks the group up by id with its members, and returns null when absent', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(null);
    const { store } = createStore({ group: { findUnique } });

    await expect(store.findById('g1')).resolves.toMatchObject({ id: 'g1' });
    await expect(store.findById('g2')).resolves.toBe(null);
    expect(findUnique.mock.calls[0][0].where).toEqual({ id: 'g1' });
    expect(findUnique.mock.calls[0][0].include).toBeDefined();
  });

  it('PGS-05: updateTotal changes only totalBudgetVnd', async () => {
    const update = vi
      .fn()
      .mockResolvedValue(row({ totalBudgetVnd: 5_000_000 }));
    const { store } = createStore({ group: { update } });

    const group = await store.updateTotal('g1', 5_000_000);

    expect(group.totalBudgetVnd).toBe(5_000_000);
    expect(update.mock.calls[0][0].where).toEqual({ id: 'g1' });
    expect(update.mock.calls[0][0].data).toEqual({ totalBudgetVnd: 5_000_000 });
  });

  it('PGS-06: setMemberStatus changes only the status, found by the (group, user) key', async () => {
    const update = vi.fn().mockResolvedValue({});
    const { store } = createStore({ groupMember: { update } });

    await store.setMemberStatus('g1', 'm1', 'inactive');

    expect(update).toHaveBeenCalledWith({
      where: { groupId_userId: { groupId: 'g1', userId: 'm1' } },
      data: { status: 'inactive' },
    });
  });

  it.each([
    ['role', { role: 'admin' }],
    ['status', { status: 'banned' }],
  ])(
    'PGS-07: an unexpected %s in the database is an error, not silently accepted',
    async (_label, change) => {
      const member = { ...row().members[0], ...change };
      const findUnique = vi.fn().mockResolvedValue(row({ members: [member] }));
      const { store } = createStore({ group: { findUnique } });

      await expect(store.findById('g1')).rejects.toThrow(/Unexpected member/);
    },
  );

  it('PGS-08: the client is only asked for when a query runs', async () => {
    const { store, source } = createStore({
      group: { findUnique: vi.fn().mockResolvedValue(null) },
    });

    expect(source).not.toHaveBeenCalled();

    await store.findById('g1');

    expect(source).toHaveBeenCalledTimes(1);
  });
});
