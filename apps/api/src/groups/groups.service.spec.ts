import { describe, expect, it, vi } from 'vitest';

import { InMemoryUserRepository } from '../auth/users/in-memory-user.repository.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { InMemoryGroupStore } from './in-memory-group.store.js';
import { GroupsService } from './groups.service.js';

const GHOST = '550e8400-e29b-41d4-a716-446655440000';

async function setup() {
  const users = new InMemoryUserRepository();
  const groups = new InMemoryGroupStore();
  const service = new GroupsService({ groups, users });

  const newUser = (name: string) =>
    users.create({
      email: `${name.toLowerCase()}@example.com`,
      displayName: name,
      passwordHash: 'aa:bb',
    });

  const owner = await newUser('Owner');
  const member = await newUser('Member');
  const stranger = await newUser('Stranger');
  const view = await service.create(owner.id, {
    name: 'Trip',
    totalBudgetVnd: 4_000_000,
  });

  groups.seedMember(view.id, { userId: member.id, spendingCapVnd: 250_000 });

  return { users, groups, service, owner, member, stranger, groupId: view.id };
}

async function problemOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(ProblemDetailsException);

  return error as ProblemDetailsException;
}

describe('GroupsService', () => {
  it('GSV-01: create makes the caller the owner and an active member without a cap', async () => {
    const { service, owner } = await setup();

    const view = await service.create(owner.id, {
      name: 'New',
      totalBudgetVnd: 1_000,
    });

    expect(view.ownerId).toBe(owner.id);
    expect(view.members).toEqual([
      {
        userId: owner.id,
        displayName: 'Owner',
        role: 'owner',
        status: 'active',
        spendingCapVnd: null,
      },
    ]);
  });

  it('GSV-02: get shows every member with name, role, status and cap, the owner first', async () => {
    const { service, owner, member, groupId } = await setup();

    const view = await service.get(member.id, groupId);

    expect(view.members.map((entry) => entry.userId)).toEqual([
      owner.id,
      member.id,
    ]);
    expect(view.members[1]).toMatchObject({
      displayName: 'Member',
      role: 'member',
      status: 'active',
      spendingCapVnd: 250_000,
    });
    expect(JSON.stringify(view)).not.toContain('example.com');
  });

  it('GSV-03: a stranger gets 404 group-not-found', async () => {
    const { service, stranger, groupId } = await setup();

    const problem = await problemOf(service.get(stranger.id, groupId));

    expect(problem).toMatchObject({ status: 404, type: 'group-not-found' });
  });

  it('GSV-04: an unknown id and a malformed id give the same problem as a stranger', async () => {
    const { service, stranger, groupId } = await setup();

    const real = await problemOf(service.get(stranger.id, groupId));
    const unknown = await problemOf(service.get(stranger.id, GHOST));
    const malformed = await problemOf(service.get(stranger.id, 'not-a-uuid'));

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

  it('GSV-05: a malformed id never reaches the store', async () => {
    const { groups, service, owner } = await setup();
    const findById = vi.spyOn(groups, 'findById');

    await problemOf(service.get(owner.id, '../../etc'));

    expect(findById).not.toHaveBeenCalled();
  });

  it('GSV-06: an inactive member, and an inactive owner, are treated as strangers', async () => {
    const { groups, service, owner, member, groupId } = await setup();

    await groups.setMemberStatus(groupId, member.id, 'inactive');
    await groups.setMemberStatus(groupId, owner.id, 'inactive');

    for (const userId of [member.id, owner.id]) {
      expect(await problemOf(service.get(userId, groupId))).toMatchObject({
        status: 404,
      });
      expect(
        await problemOf(
          service.updateTotal(userId, groupId, { totalBudgetVnd: 5 }),
        ),
      ).toMatchObject({ status: 404, type: 'group-not-found' });
    }
  });

  it('GSV-07: updateTotal checks membership (404), then owner (403), then the body (400)', async () => {
    const { service, owner, member, stranger, groupId } = await setup();
    const badBody = { totalBudgetVnd: 'x' };

    expect(
      await problemOf(service.updateTotal(stranger.id, groupId, badBody)),
    ).toMatchObject({
      status: 404,
    });
    expect(
      await problemOf(service.updateTotal(member.id, groupId, badBody)),
    ).toMatchObject({
      status: 403,
      type: 'owner-only',
    });
    expect(
      await problemOf(service.updateTotal(owner.id, groupId, badBody)),
    ).toMatchObject({
      status: 400,
      type: 'invalid-request-body',
    });
  });

  it('GSV-08: the owner changes the total and nothing else', async () => {
    const { service, owner, groupId } = await setup();

    const view = await service.updateTotal(owner.id, groupId, {
      totalBudgetVnd: 6_000_000,
      name: 'Renamed',
      ownerId: 'someone-else',
    });

    expect(view).toMatchObject({
      totalBudgetVnd: 6_000_000,
      name: 'Trip',
      ownerId: owner.id,
    });
  });

  it('GSV-09: a member leaves: inactive, with role and cap kept, still listed for the others', async () => {
    const { service, owner, member, groupId } = await setup();

    await service.leave(member.id, groupId, { hasBody: false });

    const view = await service.get(owner.id, groupId);

    expect(
      view.members.find((entry) => entry.userId === member.id),
    ).toMatchObject({
      role: 'member',
      status: 'inactive',
      spendingCapVnd: 250_000,
    });
  });

  it('GSV-10: leave checks membership (404), then the body (400), then the owner (409)', async () => {
    const { service, owner, member, stranger, groupId } = await setup();

    expect(
      await problemOf(service.leave(stranger.id, groupId, { hasBody: true })),
    ).toMatchObject({ status: 404 });
    expect(
      await problemOf(service.leave(owner.id, groupId, { hasBody: true })),
    ).toMatchObject({ status: 400, type: 'invalid-request-body' });
    expect(
      await problemOf(service.leave(owner.id, groupId, { hasBody: false })),
    ).toMatchObject({
      status: 409,
      type: 'owner-must-transfer',
      code: 'OWNER_MUST_TRANSFER',
    });
    expect(
      await problemOf(service.leave(member.id, groupId, { hasBody: true })),
    ).toMatchObject({ status: 400 });
  });

  it('GSV-11: a refused owner leave changes nothing', async () => {
    const { service, owner, groupId } = await setup();

    await problemOf(service.leave(owner.id, groupId, { hasBody: false }));

    const view = await service.get(owner.id, groupId);

    expect(view.members[0]).toMatchObject({
      userId: owner.id,
      role: 'owner',
      status: 'active',
    });
  });

  it('GSV-12: leaving twice: the second time the caller is no longer a member (404)', async () => {
    const { service, member, groupId } = await setup();

    await service.leave(member.id, groupId, { hasBody: false });

    expect(
      await problemOf(service.leave(member.id, groupId, { hasBody: false })),
    ).toMatchObject({ status: 404 });
  });

  it('GSV-13: a member whose user record is missing is shown with a placeholder name, not an error', async () => {
    const { groups, service, owner, groupId } = await setup();

    groups.seedMember(groupId, { userId: 'deleted-user' });

    const view = await service.get(owner.id, groupId);

    expect(
      view.members.find((entry) => entry.userId === 'deleted-user')
        ?.displayName,
    ).toBe('Unknown user');
  });

  it('GSV-14: list returns only the caller’s active groups, with their own role and cap', async () => {
    const { service, owner, member, stranger, groupId } = await setup();
    const second = await service.create(owner.id, {
      name: 'Second trip',
      totalBudgetVnd: 9_000_000,
    });

    const mine = await service.list(member.id);

    expect(mine).toEqual([
      {
        id: groupId,
        name: 'Trip',
        totalBudgetVnd: 4_000_000,
        ownerId: owner.id,
        userId: member.id,
        memberRole: 'member',
        spendingCapVnd: 250_000,
        activeMemberCount: 2,
      },
    ]);
    // The owner sees both of their groups, with the owner role.
    expect(
      (await service.list(owner.id)).map((group) => group.id).sort(),
    ).toEqual([groupId, second.id].sort());
    expect(
      (await service.list(owner.id)).every(
        (group) => group.memberRole === 'owner',
      ),
    ).toBe(true);
    // A user with no membership at all sees nothing.
    expect(await service.list(stranger.id)).toEqual([]);
  });

  it('GSV-15: list leaves out a group the caller left, and keeps the owner’s cap out of it', async () => {
    const { service, member, groupId } = await setup();

    await service.leave(member.id, groupId, { hasBody: false });

    expect(await service.list(member.id)).toEqual([]);
  });
});
