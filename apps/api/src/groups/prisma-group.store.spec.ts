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

  it('PGS-10: joinGroup is one upsert: create an active member, or just set an existing one active', async () => {
    const upsert = vi.fn().mockResolvedValue({
      userId: 'm1',
      role: 'member',
      status: 'active',
      spendingCapVnd: null,
      joinedAt: joined,
    });
    const { store } = createStore({ groupMember: { upsert } });

    await expect(store.joinGroup('g1', 'm1')).resolves.toEqual({
      userId: 'm1',
      role: 'member',
      status: 'active',
      spendingCapVnd: null,
      joinedAt: joined,
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { groupId_userId: { groupId: 'g1', userId: 'm1' } },
      create: {
        groupId: 'g1',
        userId: 'm1',
        role: 'member',
        status: 'active',
        spendingCapVnd: null,
      },
      update: { status: 'active' },
    });
  });

  it('PGS-11: the update part never changes the role or the cap', async () => {
    const upsert = vi.fn().mockResolvedValue({
      userId: 'm1',
      role: 'owner',
      status: 'active',
      spendingCapVnd: 5,
      joinedAt: joined,
    });
    const { store } = createStore({ groupMember: { upsert } });

    await store.joinGroup('g1', 'm1');

    expect(Object.keys(upsert.mock.calls[0][0].update)).toEqual(['status']);
  });

  it('PGS-12: when two joins collide on the unique key (P2002) it tries once more and succeeds', async () => {
    const result = {
      userId: 'm1',
      role: 'member',
      status: 'active',
      spendingCapVnd: null,
      joinedAt: joined,
    };
    const upsert = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Unique'), { code: 'P2002' }),
      )
      .mockResolvedValueOnce(result);
    const { store } = createStore({ groupMember: { upsert } });

    await expect(store.joinGroup('g1', 'm1')).resolves.toMatchObject({
      userId: 'm1',
    });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('PGS-13: any other error is passed on, and a second P2002 is not retried forever', async () => {
    const other = Object.assign(new Error('down'), { code: 'P1001' });
    const first = createStore({
      groupMember: { upsert: vi.fn().mockRejectedValue(other) },
    });

    await expect(first.store.joinGroup('g1', 'm1')).rejects.toBe(other);

    const collide = Object.assign(new Error('Unique'), { code: 'P2002' });
    const upsert = vi.fn().mockRejectedValue(collide);
    const second = createStore({ groupMember: { upsert } });

    await expect(second.store.joinGroup('g1', 'm1')).rejects.toBe(collide);
    expect(upsert).toHaveBeenCalledTimes(2);
  });
});
