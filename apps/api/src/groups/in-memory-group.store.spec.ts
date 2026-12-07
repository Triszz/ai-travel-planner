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
});
