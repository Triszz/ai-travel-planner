import { describe, expect, it, vi } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { InMemoryGroupStore } from './in-memory-group.store.js';
import { requireActiveMember } from './membership.js';

async function setup() {
  const groups = new InMemoryGroupStore();
  const group = await groups.create({
    name: 'Trip',
    totalBudgetVnd: 1000,
    ownerId: 'owner',
  });

  groups.seedMember(group.id, { userId: 'member' });
  groups.seedMember(group.id, { userId: 'gone', status: 'inactive' });

  return { groups, groupId: group.id };
}

async function problemOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(ProblemDetailsException);

  return error as ProblemDetailsException;
}

describe('requireActiveMember', () => {
  it('MEM-01: returns the group and the member for an active member', async () => {
    const { groups, groupId } = await setup();

    const result = await requireActiveMember(groups, 'member', groupId);

    expect(result.group.id).toBe(groupId);
    expect(result.member).toMatchObject({
      userId: 'member',
      role: 'member',
      status: 'active',
    });
  });

  it('MEM-02: the owner is returned with the owner role', async () => {
    const { groups, groupId } = await setup();

    expect(
      (await requireActiveMember(groups, 'owner', groupId)).member.role,
    ).toBe('owner');
  });

  it.each([
    ['a stranger', 'stranger'],
    ['a member who left', 'gone'],
  ])('MEM-03: %s gets 404 group-not-found', async (_label, userId) => {
    const { groups, groupId } = await setup();

    expect(
      await problemOf(requireActiveMember(groups, userId, groupId)),
    ).toMatchObject({
      status: 404,
      type: 'group-not-found',
      code: 'GROUP_NOT_FOUND',
    });
  });

  it('MEM-04: an inactive owner gets 404 as well', async () => {
    const { groups, groupId } = await setup();

    await groups.setMemberStatus(groupId, 'owner', 'inactive');

    expect(
      await problemOf(requireActiveMember(groups, 'owner', groupId)),
    ).toMatchObject({
      status: 404,
    });
  });

  it('MEM-05: an unknown group and a malformed id give the very same problem', async () => {
    const { groups, groupId } = await setup();

    const real = await problemOf(
      requireActiveMember(groups, 'stranger', groupId),
    );
    const unknown = await problemOf(
      requireActiveMember(
        groups,
        'stranger',
        '550e8400-e29b-41d4-a716-446655440000',
      ),
    );
    const malformed = await problemOf(
      requireActiveMember(groups, 'stranger', 'nope'),
    );

    for (const other of [unknown, malformed]) {
      expect([
        other.status,
        other.type,
        other.code,
        other.title,
        other.detail,
      ]).toEqual([real.status, real.type, real.code, real.title, real.detail]);
    }
  });

  it('MEM-06: a malformed id never reaches the store', async () => {
    const { groups } = await setup();
    const findById = vi.spyOn(groups, 'findById');

    await problemOf(requireActiveMember(groups, 'owner', '../x'));

    expect(findById).not.toHaveBeenCalled();
  });
});
