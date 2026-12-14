import { describe, expect, it } from 'vitest';

import { InMemoryGroupStore } from './in-memory-group.store.js';

const input = { name: 'Trip', totalBudgetVnd: 4_000_000, ownerId: 'owner-1' };

describe('InMemoryGroupStore', () => {
  it('GS-01: create stores the group with its owner as the first, active member and no cap', async () => {
    const store = new InMemoryGroupStore();

    const group = await store.create(input);

    expect(group.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(group).toMatchObject(input);
    expect(group.members).toEqual([
      expect.objectContaining({
        userId: 'owner-1',
        role: 'owner',
        status: 'active',
        spendingCapVnd: null,
      }),
    ]);
  });

  it('GS-02: findById returns the group, or null for an unknown id', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    await expect(store.findById(created.id)).resolves.toEqual(created);
    await expect(store.findById('nope')).resolves.toBe(null);
  });

  it('GS-03: updateTotal changes only the total and the update date', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    const updated = await store.updateTotal(created.id, 5_000_000);

    expect(updated.totalBudgetVnd).toBe(5_000_000);
    expect(updated.name).toBe('Trip');
    expect(updated.ownerId).toBe('owner-1');
    expect(updated.members).toEqual(created.members);
  });

  it('GS-04: setMemberStatus keeps the role and the cap', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    store.seedMember(created.id, { userId: 'm1', spendingCapVnd: 200_000 });
    await store.setMemberStatus(created.id, 'm1', 'inactive');

    const member = (await store.findById(created.id))?.members.find(
      (candidate) => candidate.userId === 'm1',
    );

    expect(member).toMatchObject({
      role: 'member',
      status: 'inactive',
      spendingCapVnd: 200_000,
    });
  });

  it('GS-05: setMemberStatus and updateTotal reject an unknown group or member', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    await expect(store.updateTotal('nope', 1)).rejects.toThrow();
    await expect(
      store.setMemberStatus('nope', 'x', 'inactive'),
    ).rejects.toThrow();
    await expect(
      store.setMemberStatus(created.id, 'not-a-member', 'inactive'),
    ).rejects.toThrow();
  });

  it('GS-06: a returned group is a copy; changing it does not change the store', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    created.name = 'Changed';
    created.members[0].status = 'inactive';

    const stored = await store.findById(created.id);

    expect(stored?.name).toBe('Trip');
    expect(stored?.members[0].status).toBe('active');
  });

  it('GS-07: members keep the order they joined in (owner first)', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    store.seedMember(created.id, { userId: 'm1' });
    store.seedMember(created.id, { userId: 'm2' });

    const group = await store.findById(created.id);

    expect(group?.members.map((member) => member.userId)).toEqual([
      'owner-1',
      'm1',
      'm2',
    ]);
  });

  it('GS-10: joinGroup adds a new active member with the member role and no cap', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    const member = await store.joinGroup(created.id, 'newcomer');

    expect(member).toMatchObject({
      userId: 'newcomer',
      role: 'member',
      status: 'active',
      spendingCapVnd: null,
    });
    expect(
      (await store.findById(created.id))?.members.map((m) => m.userId),
    ).toEqual(['owner-1', 'newcomer']);
  });

  it('GS-11: joinGroup brings back a member who left, keeping role and cap', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    store.seedMember(created.id, { userId: 'm1', spendingCapVnd: 300_000 });
    await store.setMemberStatus(created.id, 'm1', 'inactive');

    await expect(store.joinGroup(created.id, 'm1')).resolves.toMatchObject({
      role: 'member',
      status: 'active',
      spendingCapVnd: 300_000,
    });
  });

  it('GS-12: joinGroup brings back an inactive OWNER as the owner', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    await store.setMemberStatus(created.id, 'owner-1', 'inactive');

    await expect(store.joinGroup(created.id, 'owner-1')).resolves.toMatchObject(
      {
        role: 'owner',
        status: 'active',
      },
    );
  });

  it('GS-13: joining twice leaves one member', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    await Promise.all([
      store.joinGroup(created.id, 'm1'),
      store.joinGroup(created.id, 'm1'),
    ]);

    const members = (await store.findById(created.id))?.members.filter(
      (m) => m.userId === 'm1',
    );

    expect(members).toHaveLength(1);
  });

  it('GS-14: joinGroup on an unknown group is an error', async () => {
    await expect(
      new InMemoryGroupStore().joinGroup('nope', 'm1'),
    ).rejects.toThrow();
  });

  it('GS-15: findActiveByMember returns only active memberships, in a stable order', async () => {
    const store = new InMemoryGroupStore();
    const first = await store.create(input);
    const second = await store.create({ ...input, name: 'Second' });
    const left = await store.create({ ...input, name: 'Left' });

    store.seedMember(first.id, { userId: 'm1' });
    store.seedMember(second.id, { userId: 'm1' });
    store.seedMember(left.id, { userId: 'm1' });
    await store.setMemberStatus(left.id, 'm1', 'inactive');

    const found = await store.findActiveByMember('m1');

    expect(found.map((group) => group.id)).toEqual(
      [first.id, second.id].sort((a, b) => a.localeCompare(b)),
    );
    expect(await store.findActiveByMember('nobody')).toEqual([]);
  });

  it('GS-16: findActiveByMember returns copies, not the stored groups', async () => {
    const store = new InMemoryGroupStore();
    const created = await store.create(input);

    const [found] = await store.findActiveByMember('owner-1');
    found!.name = 'Changed';

    expect((await store.findById(created.id))?.name).toBe('Trip');
  });
});
