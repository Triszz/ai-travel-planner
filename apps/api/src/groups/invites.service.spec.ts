import { describe, expect, it, vi } from 'vitest';

import { InMemoryUserRepository } from '../auth/users/in-memory-user.repository.js';
import type { Clock } from '../common/clock.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { InMemoryGroupStore } from './in-memory-group.store.js';
import { InMemoryInviteStore } from './in-memory-invite.store.js';
import { hashInviteToken, INVITE_TTL_MS } from './invite.js';
import { InvitesService } from './invites.service.js';

const START = new Date('2026-12-07T03:00:00.000Z');

class FakeClock implements Clock {
  constructor(private current = new Date(START)) {}

  now() {
    return new Date(this.current);
  }

  advance(ms: number) {
    this.current = new Date(this.current.getTime() + ms);
  }
}

async function setup() {
  const clock = new FakeClock();
  const users = new InMemoryUserRepository();
  const groups = new InMemoryGroupStore();
  const invites = new InMemoryInviteStore();
  groups.invites = invites;
  let counter = 0;
  const generateToken = vi.fn(
    () => `${String(++counter).padStart(2, '0')}${'x'.repeat(41)}`,
  );
  const service = new InvitesService({
    groups,
    invites,
    users,
    clock,
    generateToken,
  });

  const newUser = (name: string) =>
    users.create({
      email: `${name.toLowerCase()}@example.com`,
      displayName: name,
      passwordHash: 'aa:bb',
    });

  const owner = await newUser('Owner');
  const member = await newUser('Member');
  const joiner = await newUser('Joiner');
  const stranger = await newUser('Stranger');
  const group = await groups.create({
    name: 'Trip',
    totalBudgetVnd: 1000,
    ownerId: owner.id,
  });

  groups.seedMember(group.id, { userId: member.id, spendingCapVnd: 250_000 });

  return {
    clock,
    users,
    groups,
    invites,
    service,
    generateToken,
    owner,
    member,
    joiner,
    stranger,
    groupId: group.id,
  };
}

async function problemOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(ProblemDetailsException);

  return error as ProblemDetailsException;
}

const NO_BODY = { hasBody: false };

describe('InvitesService.createInvite', () => {
  it('INVS-01: the owner gets the invite id, the token and an expiry exactly 7 days away', async () => {
    const { service, owner, groupId, generateToken } = await setup();

    const created = await service.createInvite(owner.id, groupId, NO_BODY);

    expect(created.token).toBe(generateToken.mock.results[0].value);
    expect(created.inviteId).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.expiresAt).toBe(
      new Date(START.getTime() + INVITE_TTL_MS).toISOString(),
    );
  });

  it('INVS-02: only the hash of the token is stored, never the token', async () => {
    const { service, invites, owner, groupId } = await setup();

    const created = await service.createInvite(owner.id, groupId, NO_BODY);
    const [stored] = invites.all();

    expect(stored.tokenHash).toBe(hashInviteToken(created.token));
    expect(JSON.stringify(stored)).not.toContain(created.token);
  });

  it('INVS-03: every invite gets its own token', async () => {
    const { service, owner, groupId } = await setup();

    const first = await service.createInvite(owner.id, groupId, NO_BODY);
    const second = await service.createInvite(owner.id, groupId, NO_BODY);

    expect(first.token).not.toBe(second.token);
    expect(first.inviteId).not.toBe(second.inviteId);
  });

  it('INVS-04: the default token is 43 URL-safe characters (32 random bytes)', async () => {
    const { groups, users, invites, clock, owner, groupId } = await setup();
    const service = new InvitesService({ groups, invites, users, clock });

    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('INVS-05: checks run in order: stranger 404, member 403, owner with a body 400', async () => {
    const { service, owner, member, stranger, groupId } = await setup();

    expect(
      await problemOf(
        service.createInvite(stranger.id, groupId, { hasBody: true }),
      ),
    ).toMatchObject({
      status: 404,
      type: 'group-not-found',
    });
    expect(
      await problemOf(
        service.createInvite(member.id, groupId, { hasBody: true }),
      ),
    ).toMatchObject({
      status: 403,
      type: 'owner-only',
    });
    expect(
      await problemOf(
        service.createInvite(owner.id, groupId, { hasBody: true }),
      ),
    ).toMatchObject({
      status: 400,
      type: 'invalid-request-body',
    });
  });

  it('INVS-06: nothing is stored when the request is refused', async () => {
    const { service, invites, member, stranger, groupId } = await setup();

    await problemOf(service.createInvite(member.id, groupId, NO_BODY));
    await problemOf(service.createInvite(stranger.id, groupId, NO_BODY));

    expect(invites.all()).toHaveLength(0);
  });

  it('INVS-07: an inactive owner cannot create an invite (404)', async () => {
    const { service, groups, owner, groupId } = await setup();

    await groups.setMemberStatus(groupId, owner.id, 'inactive');

    expect(
      await problemOf(service.createInvite(owner.id, groupId, NO_BODY)),
    ).toMatchObject({
      status: 404,
      type: 'group-not-found',
    });
  });
});

describe('InvitesService.acceptInvite', () => {
  it('INVS-10: a new user joins as an active member with the member role and no cap', async () => {
    const { service, owner, joiner, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    const accepted = await service.acceptInvite(joiner.id, token, NO_BODY);

    expect(accepted).toEqual({
      groupId,
      member: {
        userId: joiner.id,
        displayName: 'Joiner',
        role: 'member',
        status: 'active',
        spendingCapVnd: null,
      },
    });
  });

  it('INVS-11: many different users can accept the same invite', async () => {
    const { service, groups, owner, joiner, stranger, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    await service.acceptInvite(joiner.id, token, NO_BODY);
    await service.acceptInvite(stranger.id, token, NO_BODY);

    const active = (await groups.findById(groupId))?.members.filter(
      (m) => m.status === 'active',
    );

    expect(active?.map((m) => m.userId)).toEqual(
      expect.arrayContaining([joiner.id, stranger.id]),
    );
  });

  it('INVS-12: accepting twice leaves one member and answers the same both times', async () => {
    const { service, groups, owner, joiner, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    const first = await service.acceptInvite(joiner.id, token, NO_BODY);
    const second = await service.acceptInvite(joiner.id, token, NO_BODY);

    expect(second).toEqual(first);
    expect(
      (await groups.findById(groupId))?.members.filter(
        (m) => m.userId === joiner.id,
      ),
    ).toHaveLength(1);
  });

  it('INVS-13: an active member who accepts is not changed (role and cap stay)', async () => {
    const { service, owner, member, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    const accepted = await service.acceptInvite(member.id, token, NO_BODY);

    expect(accepted.member).toMatchObject({
      role: 'member',
      status: 'active',
      spendingCapVnd: 250_000,
    });
  });

  it('INVS-14: a member who left comes back active with the same role and cap', async () => {
    const { service, groups, owner, member, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    await groups.setMemberStatus(groupId, member.id, 'inactive');

    const accepted = await service.acceptInvite(member.id, token, NO_BODY);

    expect(accepted.member).toMatchObject({
      role: 'member',
      status: 'active',
      spendingCapVnd: 250_000,
    });
  });

  it('INVS-15: an inactive owner who accepts is an active owner again', async () => {
    const { service, groups, owner, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    await groups.setMemberStatus(groupId, owner.id, 'inactive');

    const accepted = await service.acceptInvite(owner.id, token, NO_BODY);

    expect(accepted.member).toMatchObject({ role: 'owner', status: 'active' });
  });

  it('INVS-16: the invite works until the moment it expires, and not from that moment on', async () => {
    const { service, clock, owner, joiner, stranger, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    clock.advance(INVITE_TTL_MS - 1);
    await expect(
      service.acceptInvite(joiner.id, token, NO_BODY),
    ).resolves.toHaveProperty('groupId');

    clock.advance(1);
    expect(
      await problemOf(service.acceptInvite(stranger.id, token, NO_BODY)),
    ).toMatchObject({
      status: 404,
      type: 'invite-not-found',
      code: 'INVITE_NOT_FOUND',
    });
  });

  it('INVS-17: a revoked invite cannot be accepted', async () => {
    const { service, owner, joiner, groupId } = await setup();
    const { token, inviteId } = await service.createInvite(
      owner.id,
      groupId,
      NO_BODY,
    );

    await service.revokeInvite(owner.id, groupId, inviteId);

    expect(
      await problemOf(service.acceptInvite(joiner.id, token, NO_BODY)),
    ).toMatchObject({
      status: 404,
      type: 'invite-not-found',
    });
  });

  it('INVS-18: unknown, expired, revoked and malformed tokens give exactly the same problem', async () => {
    const { service, clock, owner, joiner, groupId } = await setup();
    const expired = await service.createInvite(owner.id, groupId, NO_BODY);
    const revoked = await service.createInvite(owner.id, groupId, NO_BODY);

    await service.revokeInvite(owner.id, groupId, revoked.inviteId);
    clock.advance(INVITE_TTL_MS);

    const problems = await Promise.all(
      [expired.token, revoked.token, 'z'.repeat(43), 'short', ''].map((token) =>
        problemOf(service.acceptInvite(joiner.id, token, NO_BODY)),
      ),
    );
    const shapes = problems.map((p) =>
      JSON.stringify([p.status, p.type, p.code, p.title, p.detail]),
    );

    expect(new Set(shapes).size).toBe(1);
  });

  it('INVS-19: a malformed token never reaches the store', async () => {
    const { service, invites, joiner } = await setup();
    const find = vi.spyOn(invites, 'findByTokenHash');

    await problemOf(service.acceptInvite(joiner.id, '../../x', NO_BODY));

    expect(find).not.toHaveBeenCalled();
  });

  it('INVS-20: the invite is checked before the body: a bad token with a body is 404, a good one is 400', async () => {
    const { service, owner, joiner, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    expect(
      await problemOf(
        service.acceptInvite(joiner.id, 'z'.repeat(43), { hasBody: true }),
      ),
    ).toMatchObject({
      status: 404,
    });
    expect(
      await problemOf(
        service.acceptInvite(joiner.id, token, { hasBody: true }),
      ),
    ).toMatchObject({
      status: 400,
      type: 'invalid-request-body',
    });
  });

  it('INVS-21: a refused accept makes nobody a member', async () => {
    const { service, groups, owner, joiner, groupId } = await setup();
    const { token } = await service.createInvite(owner.id, groupId, NO_BODY);

    await problemOf(service.acceptInvite(joiner.id, token, { hasBody: true }));

    expect(
      (await groups.findById(groupId))?.members.some(
        (m) => m.userId === joiner.id,
      ),
    ).toBe(false);
  });
});

describe('InvitesService.revokeInvite', () => {
  it('INVS-30: the owner revokes; members who already joined stay active', async () => {
    const { service, groups, owner, joiner, groupId } = await setup();
    const { token, inviteId } = await service.createInvite(
      owner.id,
      groupId,
      NO_BODY,
    );

    await service.acceptInvite(joiner.id, token, NO_BODY);
    await service.revokeInvite(owner.id, groupId, inviteId);

    const entry = (await groups.findById(groupId))?.members.find(
      (m) => m.userId === joiner.id,
    );

    expect(entry?.status).toBe('active');
  });

  it('INVS-31: revoking twice is fine and keeps the first revocation time', async () => {
    const { service, clock, invites, owner, groupId } = await setup();
    const { inviteId } = await service.createInvite(owner.id, groupId, NO_BODY);

    await service.revokeInvite(owner.id, groupId, inviteId);
    const first = (await invites.findById(inviteId))?.revokedAt;

    clock.advance(60_000);
    await service.revokeInvite(owner.id, groupId, inviteId);

    expect((await invites.findById(inviteId))?.revokedAt).toEqual(first);
  });

  it('INVS-32: checks run in order: stranger 404, member 403, then the invite 404', async () => {
    const { service, owner, member, stranger, groupId } = await setup();
    const { inviteId } = await service.createInvite(owner.id, groupId, NO_BODY);

    expect(
      await problemOf(service.revokeInvite(stranger.id, groupId, inviteId)),
    ).toMatchObject({
      type: 'group-not-found',
    });
    expect(
      await problemOf(service.revokeInvite(member.id, groupId, inviteId)),
    ).toMatchObject({
      status: 403,
      type: 'owner-only',
    });
    expect(
      await problemOf(
        service.revokeInvite(
          owner.id,
          groupId,
          '550e8400-e29b-41d4-a716-446655440000',
        ),
      ),
    ).toMatchObject({ status: 404, type: 'invite-not-found' });
  });

  it('INVS-33: an invite of another group, and a malformed id, are invite-not-found and revoke nothing', async () => {
    const { service, groups, invites, owner, joiner, groupId } = await setup();
    const other = await groups.create({
      name: 'Other',
      totalBudgetVnd: 1,
      ownerId: joiner.id,
    });
    const foreign = await service.createInvite(joiner.id, other.id, NO_BODY);

    expect(
      await problemOf(
        service.revokeInvite(owner.id, groupId, foreign.inviteId),
      ),
    ).toMatchObject({
      status: 404,
      type: 'invite-not-found',
    });
    expect(
      await problemOf(service.revokeInvite(owner.id, groupId, 'nope')),
    ).toMatchObject({
      type: 'invite-not-found',
    });
    expect((await invites.findById(foreign.inviteId))?.revokedAt).toBe(null);
  });
});
