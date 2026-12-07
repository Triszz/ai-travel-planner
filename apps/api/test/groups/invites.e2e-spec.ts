import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import type { InMemoryInviteStore } from '../../src/groups/in-memory-invite.store.js';
import { hashInviteToken, INVITE_TTL_MS } from '../../src/groups/invite.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';
import type { TestClock } from '../support/test-clock.js';

/**
 * Contract: docs/contract/groups-contract.md, section 4
 * (INV-*, plus INACT-02/05/07, LEAVE-07, JWT-09).
 */

const PROBLEM = 'urn:ai-travel-planner:problems:';

describe('invites', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let groupStore: InMemoryGroupStore;
  let inviteStore: InMemoryInviteStore;
  let clock: TestClock;

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    groupStore = created.groupStore;
    inviteStore = created.inviteStore;
    clock = created.clock;
  });

  afterAll(async () => {
    await close();
  });

  const http = () => request(app.getHttpServer());

  async function scene() {
    const owner = await registerUser(app, 'Owner');
    const member = await registerUser(app, 'Member');
    const joiner = await registerUser(app, 'Joiner');
    const stranger = await registerUser(app, 'Stranger');

    const group = await http()
      .post('/api/v1/groups')
      .set('Authorization', owner.bearer)
      .send({ name: 'Saigon weekend', totalBudgetVnd: 4_000_000 });

    groupStore.seedMember(group.body.id, {
      userId: member.userId,
      spendingCapVnd: 250_000,
    });

    return {
      owner,
      member,
      joiner,
      stranger,
      groupId: group.body.id as string,
    };
  }

  const createInvite = (
    user: RegisteredUser,
    groupId: string,
    body?: unknown,
  ) => {
    const call = http()
      .post(`/api/v1/groups/${groupId}/invites`)
      .set('Authorization', user.bearer);

    return body === undefined ? call : call.send(body as object);
  };
  const revokeInvite = (
    user: RegisteredUser,
    groupId: string,
    inviteId: string,
  ) =>
    http()
      .delete(`/api/v1/groups/${groupId}/invites/${inviteId}`)
      .set('Authorization', user.bearer);
  const accept = (user: RegisteredUser, token: string, body?: unknown) => {
    const call = http()
      .post(`/api/v1/invites/${token}/accept`)
      .set('Authorization', user.bearer);

    return body === undefined ? call : call.send(body as object);
  };
  const readGroup = (user: RegisteredUser, groupId: string) =>
    http().get(`/api/v1/groups/${groupId}`).set('Authorization', user.bearer);

  async function newInvite(owner: RegisteredUser, groupId: string) {
    const response = await createInvite(owner, groupId);

    expect(response.status).toBe(201);

    return response.body as {
      inviteId: string;
      token: string;
      expiresAt: string;
    };
  }

  function expectProblem(
    response: request.Response,
    status: number,
    type: string,
  ) {
    expect(response.status).toBe(status);
    expect(response.headers['content-type']).toMatch(
      /application\/problem\+json/,
    );
    expect(response.body.type).toBe(`${PROBLEM}${type}`);
  }

  describe('create', () => {
    it('INV-01: the owner gets 201 with the invite id, a 43 character token and an expiry 7 days ahead', async () => {
      const { owner, groupId } = await scene();
      const before = clock.now().getTime();

      const response = await createInvite(owner, groupId);

      expect(response.status).toBe(201);
      expect(Object.keys(response.body).sort()).toEqual([
        'expiresAt',
        'inviteId',
        'token',
      ]);
      expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(new Date(response.body.expiresAt).getTime()).toBe(
        before + INVITE_TTL_MS,
      );
    });

    it('INV-01b: only the hash is stored, and every invite has its own token', async () => {
      const { owner, groupId } = await scene();

      const first = await newInvite(owner, groupId);
      const second = await newInvite(owner, groupId);
      const stored = inviteStore
        .all()
        .filter((invite) => invite.groupId === groupId);

      expect(first.token).not.toBe(second.token);
      expect(stored.map((invite) => invite.tokenHash)).toEqual(
        expect.arrayContaining([
          hashInviteToken(first.token),
          hashInviteToken(second.token),
        ]),
      );
      expect(JSON.stringify(stored)).not.toContain(first.token);
      expect(JSON.stringify(stored)).not.toContain(second.token);
    });

    it('INV-02: a member who is not the owner gets 403 owner-only and no invite is created', async () => {
      const { member, groupId } = await scene();
      const before = inviteStore.all().length;

      expectProblem(await createInvite(member, groupId), 403, 'owner-only');
      expect(inviteStore.all().length).toBe(before);
    });

    it('INV-10: a stranger gets 404 group-not-found', async () => {
      const { stranger, groupId } = await scene();

      expectProblem(
        await createInvite(stranger, groupId),
        404,
        'group-not-found',
      );
    });

    it('INV-11: the owner who sends a body gets 400 and no invite is created', async () => {
      const { owner, groupId } = await scene();
      const before = inviteStore.all().length;

      expectProblem(
        await createInvite(owner, groupId, { note: 'hi' }),
        400,
        'invalid-request-body',
      );
      expect(inviteStore.all().length).toBe(before);
    });

    it('INV-12: a malformed groupId is 404 group-not-found', async () => {
      const { owner } = await scene();

      expectProblem(
        await createInvite(owner, 'not-a-uuid'),
        404,
        'group-not-found',
      );
    });

    it('INACT-02: an inactive member cannot create an invite (404)', async () => {
      const { member, groupId } = await scene();

      await groupStore.setMemberStatus(groupId, member.userId, 'inactive');

      expectProblem(
        await createInvite(member, groupId),
        404,
        'group-not-found',
      );
    });

    it('INACT-05: an inactive owner cannot create or revoke an invite (404)', async () => {
      const { owner, groupId } = await scene();
      const { inviteId } = await newInvite(owner, groupId);

      await groupStore.setMemberStatus(groupId, owner.userId, 'inactive');

      expectProblem(await createInvite(owner, groupId), 404, 'group-not-found');
      expectProblem(
        await revokeInvite(owner, groupId, inviteId),
        404,
        'group-not-found',
      );
    });
  });

  describe('accept', () => {
    it('INV-03: a user accepts a valid invite and is an active member, role member, no cap', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      const response = await accept(joiner, token);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        groupId,
        member: {
          userId: joiner.userId,
          displayName: 'Joiner',
          role: 'member',
          status: 'active',
          spendingCapVnd: null,
        },
      });
      expect((await readGroup(joiner, groupId)).status).toBe(200);
    });

    it('INV-07: two different users accept the same invite, and both are in the group', async () => {
      const { owner, joiner, stranger, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      expect((await accept(joiner, token)).status).toBe(200);
      expect((await accept(stranger, token)).status).toBe(200);

      const ids = (await readGroup(owner, groupId)).body.members.map(
        (entry: { userId: string }) => entry.userId,
      );

      expect(ids).toEqual(
        expect.arrayContaining([joiner.userId, stranger.userId]),
      );
    });

    it('INV-04: accepting the same invite twice is 200 both times and one member only', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      const first = await accept(joiner, token);
      const second = await accept(joiner, token);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body).toEqual(first.body);

      const members = (await readGroup(owner, groupId)).body.members.filter(
        (entry: { userId: string }) => entry.userId === joiner.userId,
      );

      expect(members).toHaveLength(1);
    });

    it('INV-13: a member who is already active is unchanged (role and cap stay)', async () => {
      const { owner, member, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      const response = await accept(member, token);

      expect(response.status).toBe(200);
      expect(response.body.member).toMatchObject({
        role: 'member',
        spendingCapVnd: 250_000,
      });
    });

    it('INV-09: an inactive member who accepts is active again, with the same role and cap', async () => {
      const { owner, member, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      await groupStore.setMemberStatus(groupId, member.userId, 'inactive');

      const response = await accept(member, token);

      expect(response.status).toBe(200);
      expect(response.body.member).toMatchObject({
        status: 'active',
        role: 'member',
        spendingCapVnd: 250_000,
      });
    });

    it('LEAVE-07: a member leaves through the API and comes back with an invite, same role and cap', async () => {
      const { owner, member, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      expect(
        (
          await http()
            .post(`/api/v1/groups/${groupId}/leave`)
            .set('Authorization', member.bearer)
        ).status,
      ).toBe(204);
      expect((await readGroup(member, groupId)).status).toBe(404);

      const response = await accept(member, token);

      expect(response.body.member).toMatchObject({
        status: 'active',
        role: 'member',
        spendingCapVnd: 250_000,
      });
      expect((await readGroup(member, groupId)).status).toBe(200);
    });

    it('INACT-07: an inactive owner who accepts a valid invite is an active owner again', async () => {
      const { owner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      await groupStore.setMemberStatus(groupId, owner.userId, 'inactive');

      const response = await accept(owner, token);

      expect(response.status).toBe(200);
      expect(response.body.member).toMatchObject({
        role: 'owner',
        status: 'active',
      });
      expect((await readGroup(owner, groupId)).body.ownerId).toBe(owner.userId);
    });

    it('INV-05: an expired invite is 404 invite-not-found, and nobody is added', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      clock.advance(INVITE_TTL_MS);

      expectProblem(await accept(joiner, token), 404, 'invite-not-found');
      expect((await readGroup(joiner, groupId)).status).toBe(404);
    });

    it('INV-05b: one millisecond before the expiry the invite still works', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      clock.advance(INVITE_TTL_MS - 1);

      expect((await accept(joiner, token)).status).toBe(200);
    });

    it('INV-06: a revoked invite is 404 invite-not-found', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token, inviteId } = await newInvite(owner, groupId);

      expect((await revokeInvite(owner, groupId, inviteId)).status).toBe(204);
      expectProblem(await accept(joiner, token), 404, 'invite-not-found');
    });

    it('INV-14: unknown, expired, revoked and malformed tokens cannot be told apart', async () => {
      const { owner, joiner, groupId } = await scene();
      const expired = await newInvite(owner, groupId);
      const revoked = await newInvite(owner, groupId);

      await revokeInvite(owner, groupId, revoked.inviteId);
      clock.advance(INVITE_TTL_MS);

      const bodies = new Set<string>();

      for (const token of [
        expired.token,
        revoked.token,
        'z'.repeat(43),
        'short',
        'x'.repeat(100),
      ]) {
        const response = await accept(joiner, token);
        const {
          traceId: _traceId,
          instance: _instance,
          ...stable
        } = response.body as Record<string, unknown>;

        expect(response.status).toBe(404);
        bodies.add(JSON.stringify(stable));
      }

      expect(bodies.size).toBe(1);
    });

    it('INV-15: a valid invite with a body is 400 and nobody is added', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      expectProblem(
        await accept(joiner, token, { role: 'owner' }),
        400,
        'invalid-request-body',
      );
      expect((await readGroup(joiner, groupId)).status).toBe(404);
    });

    it('INV-16: nobody can make themselves the owner through an invite', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      await accept(joiner, token);

      const joined = (await readGroup(owner, groupId)).body.members.find(
        (entry: { userId: string }) => entry.userId === joiner.userId,
      );

      expect(joined.role).toBe('member');
    });

    it('JWT-09: an invalid token on accept adds nobody', async () => {
      const { owner, joiner, groupId } = await scene();
      const { token } = await newInvite(owner, groupId);

      const response = await http()
        .post(`/api/v1/invites/${token}/accept`)
        .set('Authorization', 'Bearer not-a-token');

      expect(response.status).toBe(401);
      expect((await readGroup(joiner, groupId)).status).toBe(404);
    });
  });

  describe('revoke', () => {
    it('INV-08: after the owner revokes, a member who already joined stays, and new accepts fail', async () => {
      const { owner, joiner, stranger, groupId } = await scene();
      const { token, inviteId } = await newInvite(owner, groupId);

      await accept(joiner, token);
      expect((await revokeInvite(owner, groupId, inviteId)).status).toBe(204);

      expectProblem(await accept(stranger, token), 404, 'invite-not-found');
      expect((await readGroup(joiner, groupId)).status).toBe(200);
    });

    it('INV-17: revoking twice is 204 both times', async () => {
      const { owner, groupId } = await scene();
      const { inviteId } = await newInvite(owner, groupId);

      expect((await revokeInvite(owner, groupId, inviteId)).status).toBe(204);
      expect((await revokeInvite(owner, groupId, inviteId)).status).toBe(204);
    });

    it('INV-18: a member who is not the owner gets 403 and the invite keeps working', async () => {
      const { owner, member, joiner, groupId } = await scene();
      const { token, inviteId } = await newInvite(owner, groupId);

      expectProblem(
        await revokeInvite(member, groupId, inviteId),
        403,
        'owner-only',
      );
      expect((await accept(joiner, token)).status).toBe(200);
    });

    it('INV-19: a stranger gets 404 group-not-found', async () => {
      const { owner, stranger, groupId } = await scene();
      const { inviteId } = await newInvite(owner, groupId);

      expectProblem(
        await revokeInvite(stranger, groupId, inviteId),
        404,
        'group-not-found',
      );
    });

    it('INV-20: the invite of another group, an unknown id and a malformed id are 404 invite-not-found', async () => {
      const { owner, groupId } = await scene();
      const other = await scene();
      const foreign = await newInvite(other.owner, other.groupId);

      for (const inviteId of [
        foreign.inviteId,
        '550e8400-e29b-41d4-a716-446655440000',
        'nope',
      ]) {
        expectProblem(
          await revokeInvite(owner, groupId, inviteId),
          404,
          'invite-not-found',
        );
      }

      // the other group's invite is untouched
      expect((await accept(owner, foreign.token)).status).toBe(200);
    });
  });
});
