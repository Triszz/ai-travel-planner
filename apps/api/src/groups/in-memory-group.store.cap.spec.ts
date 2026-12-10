import { describe, expect, it } from 'vitest';

import { InMemoryGroupStore } from './in-memory-group.store.js';

async function setup() {
  const store = new InMemoryGroupStore();
  const group = await store.create({
    name: 'Trip',
    totalBudgetVnd: 1_000_000,
    ownerId: 'owner',
  });

  store.seedMember(group.id, { userId: 'a', spendingCapVnd: 100_000 });
  store.seedMember(group.id, { userId: 'b', spendingCapVnd: 200_000 });

  return { store, groupId: group.id };
}

describe('InMemoryGroupStore.setMemberCap', () => {
  it('IMC-01: changes only that member and returns the member', async () => {
    const { store, groupId } = await setup();

    const member = await store.setMemberCap(groupId, 'a', 50_000);

    expect(member).toMatchObject({
      userId: 'a',
      role: 'member',
      status: 'active',
      spendingCapVnd: 50_000,
    });

    const group = await store.findById(groupId);

    expect(group?.members.map((entry) => entry.spendingCapVnd)).toEqual([
      null,
      50_000,
      200_000,
    ]);
  });

  it('IMC-02: null clears the cap, 0 is kept as 0', async () => {
    const { store, groupId } = await setup();

    expect((await store.setMemberCap(groupId, 'a', null)).spendingCapVnd).toBe(
      null,
    );
    expect((await store.setMemberCap(groupId, 'b', 0)).spendingCapVnd).toBe(0);
  });

  it('IMC-03: does not change status or role, also for an inactive member', async () => {
    const { store, groupId } = await setup();

    await store.setMemberStatus(groupId, 'a', 'inactive');
    const member = await store.setMemberCap(groupId, 'a', 10);

    expect(member).toMatchObject({ status: 'inactive', role: 'member' });
  });

  it('IMC-04: returns a copy, so changing it does not change the store', async () => {
    const { store, groupId } = await setup();
    const member = await store.setMemberCap(groupId, 'a', 10);

    member.spendingCapVnd = 999;

    expect(
      (await store.findById(groupId))?.members.find((m) => m.userId === 'a')
        ?.spendingCapVnd,
    ).toBe(10);
  });

  it('IMC-05: throws for a member who is not in the group', async () => {
    const { store, groupId } = await setup();

    await expect(store.setMemberCap(groupId, 'ghost', 1)).rejects.toThrow();
  });
});
