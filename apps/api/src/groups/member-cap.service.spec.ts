import { describe, expect, it } from 'vitest';

import { InMemoryUserRepository } from '../auth/users/in-memory-user.repository.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { GroupsService } from './groups.service.js';
import { InMemoryGroupStore } from './in-memory-group.store.js';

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
  const other = await newUser('Other');
  const left = await newUser('Left');
  const stranger = await newUser('Stranger');
  const view = await service.create(owner.id, {
    name: 'Trip',
    totalBudgetVnd: 4_000_000,
  });

  groups.seedMember(view.id, { userId: member.id, spendingCapVnd: 250_000 });
  groups.seedMember(view.id, { userId: other.id, spendingCapVnd: 400_000 });
  groups.seedMember(view.id, {
    userId: left.id,
    status: 'inactive',
    spendingCapVnd: 100_000,
  });

  return { groups, service, owner, member, other, left, stranger, id: view.id };
}

async function problemOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(ProblemDetailsException);

  return error as ProblemDetailsException;
}

/** Contract: groups-contract.md, section 5.1. */
describe('GroupsService.setMemberCap', () => {
  it('CAPS-01: a member sets their own cap and gets their member view back', async () => {
    const { service, member, id } = await setup();

    const result = await service.setMemberCap(member.id, id, member.id, {
      spendingCapVnd: 150_000,
    });

    expect(result).toEqual({
      userId: member.id,
      displayName: 'Member',
      role: 'member',
      status: 'active',
      spendingCapVnd: 150_000,
    });
  });

  it('CAPS-02: the new cap is stored, and nobody else changes', async () => {
    const { service, member, other, id } = await setup();

    await service.setMemberCap(member.id, id, member.id, {
      spendingCapVnd: 150_000,
    });
    const view = await service.get(member.id, id);

    expect(
      view.members.find((entry) => entry.userId === member.id)?.spendingCapVnd,
    ).toBe(150_000);
    expect(
      view.members.find((entry) => entry.userId === other.id)?.spendingCapVnd,
    ).toBe(400_000);
  });

  it('CAPS-03: null clears the cap', async () => {
    const { service, member, id } = await setup();

    const result = await service.setMemberCap(member.id, id, member.id, {
      spendingCapVnd: null,
    });

    expect(result.spendingCapVnd).toBeNull();
  });

  it('CAPS-04: the owner can set their own cap', async () => {
    const { service, owner, id } = await setup();

    const result = await service.setMemberCap(owner.id, id, owner.id, {
      spendingCapVnd: 0,
    });

    expect(result).toMatchObject({ role: 'owner', spendingCapVnd: 0 });
  });

  it('CAPS-05: a member cannot set another member\'s cap (403 cap-forbidden) and it stays unchanged', async () => {
    const { service, member, other, id } = await setup();

    const problem = await problemOf(
      service.setMemberCap(member.id, id, other.id, { spendingCapVnd: 1 }),
    );

    expect(problem.status).toBe(403);
    expect(problem.type).toBe('cap-forbidden');
    expect(
      (await service.get(other.id, id)).members.find(
        (entry) => entry.userId === other.id,
      )?.spendingCapVnd,
    ).toBe(400_000);
  });

  it('CAPS-06: the owner has no override: setting a member\'s cap is 403', async () => {
    const { service, owner, member, id } = await setup();

    const problem = await problemOf(
      service.setMemberCap(owner.id, id, member.id, { spendingCapVnd: 1 }),
    );

    expect(problem.status).toBe(403);
    expect(problem.type).toBe('cap-forbidden');
  });

  it('CAPS-07: a stranger gets 404 group-not-found, never 403', async () => {
    const { service, stranger, member, id } = await setup();

    const problem = await problemOf(
      service.setMemberCap(stranger.id, id, member.id, { spendingCapVnd: 1 }),
    );

    expect(problem.status).toBe(404);
    expect(problem.type).toBe('group-not-found');
  });

  it('CAPS-08: an inactive member (and an unknown or malformed group id) gets 404', async () => {
    const { service, left, member, id } = await setup();

    for (const groupId of [id, GHOST, 'not-a-uuid']) {
      const problem = await problemOf(
        service.setMemberCap(left.id, groupId, left.id, {
          spendingCapVnd: 1,
        }),
      );

      expect(problem.type).toBe('group-not-found');
    }

    const unknownGroup = await problemOf(
      service.setMemberCap(member.id, GHOST, member.id, { spendingCapVnd: 1 }),
    );

    expect(unknownGroup.type).toBe('group-not-found');
  });

  it('CAPS-09: order of checks: stranger 404, then other member 403, then own invalid body 400', async () => {
    const { service, stranger, member, other, id } = await setup();
    const bad = { spendingCapVnd: -5 };

    expect(
      (await problemOf(service.setMemberCap(stranger.id, id, member.id, bad)))
        .status,
    ).toBe(404);
    expect(
      (await problemOf(service.setMemberCap(member.id, id, other.id, bad)))
        .status,
    ).toBe(403);
    expect(
      (await problemOf(service.setMemberCap(member.id, id, member.id, bad)))
        .status,
    ).toBe(400);
  });

  it('CAPS-10: a target that is not a valid user id is 403, because it is not the caller', async () => {
    const { service, member, id } = await setup();

    const problem = await problemOf(
      service.setMemberCap(member.id, id, 'not-a-user', { spendingCapVnd: 1 }),
    );

    expect(problem.status).toBe(403);
    expect(problem.type).toBe('cap-forbidden');
  });
});
