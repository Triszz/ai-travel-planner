import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';

/**
 * Contract: docs/contract/groups-contract.md, section 5
 * (CAP-01 .. CAP-07, INACT-06, and the authorization rules around them).
 */

const GHOST = '550e8400-e29b-41d4-a716-446655440000';
const PROBLEM = 'urn:ai-travel-planner:problems:';

describe('member caps', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let store: InMemoryGroupStore;

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    store = created.groupStore;
  });

  afterAll(async () => {
    await close();
  });

  const http = () => request(app.getHttpServer());

  /** Owner, two members (caps 250000 and none), one stranger. */
  async function scene() {
    const owner = await registerUser(app, 'Owner');
    const member = await registerUser(app, 'Member');
    const friend = await registerUser(app, 'Friend');
    const stranger = await registerUser(app, 'Stranger');
    const created = await http()
      .post('/api/v1/groups')
      .set('Authorization', owner.bearer)
      .send({ name: 'Saigon weekend', totalBudgetVnd: 4_000_000 });
    const id = created.body.id as string;

    store.seedMember(id, { userId: member.userId, spendingCapVnd: 250_000 });
    store.seedMember(id, { userId: friend.userId });

    return { owner, member, friend, stranger, id };
  }

  const setCap = (
    user: RegisteredUser,
    groupId: string,
    targetUserId: string,
    body: unknown,
  ) =>
    http()
      .patch(`/api/v1/groups/${groupId}/members/${targetUserId}/cap`)
      .set('Authorization', user.bearer)
      .send(body as object);

  const readGroup = (user: RegisteredUser, groupId: string) =>
    http().get(`/api/v1/groups/${groupId}`).set('Authorization', user.bearer);

  const capOf = (
    group: {
      members: Array<{ userId: string; spendingCapVnd: number | null }>;
    },
    userId: string,
  ) => group.members.find((entry) => entry.userId === userId)?.spendingCapVnd;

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

  describe('setting your own cap', () => {
    it('CAP-01: a member sets their own cap', async () => {
      const { member, id } = await scene();

      const response = await setCap(member, id, member.userId, {
        spendingCapVnd: 180_000,
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        userId: member.userId,
        displayName: 'Member',
        role: 'member',
        status: 'active',
        spendingCapVnd: 180_000,
      });
    });

    it('CAP-01b: every other member sees the new cap in the group', async () => {
      const { member, owner, friend, id } = await scene();

      await setCap(member, id, member.userId, { spendingCapVnd: 180_000 });

      for (const reader of [owner, friend, member]) {
        const group = await readGroup(reader, id);

        expect(capOf(group.body, member.userId)).toBe(180_000);
      }
    });

    it('CAP-01c: the owner can set their own cap', async () => {
      const { owner, id } = await scene();

      const response = await setCap(owner, id, owner.userId, {
        spendingCapVnd: 300_000,
      });

      expect(response.status).toBe(200);
      expect(response.body.role).toBe('owner');
      expect(response.body.spendingCapVnd).toBe(300_000);
    });

    it('CAP-01d: a cap of 0 and the limit 1_000_000_000 are accepted', async () => {
      const { member, id } = await scene();

      for (const value of [0, 1_000_000_000]) {
        const response = await setCap(member, id, member.userId, {
          spendingCapVnd: value,
        });

        expect(response.status).toBe(200);
        expect(response.body.spendingCapVnd).toBe(value);
      }
    });

    it('CAP-06: null clears the cap', async () => {
      const { member, id } = await scene();

      const response = await setCap(member, id, member.userId, {
        spendingCapVnd: null,
      });

      expect(response.status).toBe(200);
      expect(response.body.spendingCapVnd).toBeNull();
      expect(capOf((await readGroup(member, id)).body, member.userId)).toBe(
        null,
      );
    });

    it('CAP-08: changing a cap does not change the total, the owner or the other caps', async () => {
      const { member, friend, owner, id } = await scene();

      await setCap(member, id, member.userId, { spendingCapVnd: 99_000 });
      const group = (await readGroup(owner, id)).body;

      expect(group.totalBudgetVnd).toBe(4_000_000);
      expect(group.ownerId).toBe(owner.userId);
      expect(capOf(group, friend.userId)).toBeNull();
    });
  });

  describe("nobody sets another member's cap", () => {
    it("CAP-02: a member sets another member's cap: 403 cap-forbidden, nothing changes", async () => {
      const { member, friend, owner, id } = await scene();

      const response = await setCap(friend, id, member.userId, {
        spendingCapVnd: 1,
      });

      expectProblem(response, 403, 'cap-forbidden');
      expect(capOf((await readGroup(owner, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it("CAP-03: the owner sets another member's cap: 403 cap-forbidden, nothing changes", async () => {
      const { owner, member, id } = await scene();

      const response = await setCap(owner, id, member.userId, {
        spendingCapVnd: 1,
      });

      expectProblem(response, 403, 'cap-forbidden');
      expect(capOf((await readGroup(member, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it("CAP-03b: the owner cannot clear a member's cap either", async () => {
      const { owner, member, id } = await scene();

      const response = await setCap(owner, id, member.userId, {
        spendingCapVnd: null,
      });

      expectProblem(response, 403, 'cap-forbidden');
      expect(capOf((await readGroup(member, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it('CAP-09: the identity comes from the token, not the body: a userId or caller in the body changes nothing', async () => {
      const { friend, member, id } = await scene();

      const response = await setCap(friend, id, member.userId, {
        spendingCapVnd: 1,
        userId: friend.userId,
        callerId: friend.userId,
        role: 'owner',
      });

      expectProblem(response, 403, 'cap-forbidden');
      expect(capOf((await readGroup(member, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it('CAP-09b: a userId in the body cannot redirect a valid own-cap request to someone else', async () => {
      const { friend, member, id } = await scene();

      const response = await setCap(friend, id, friend.userId, {
        spendingCapVnd: 77_000,
        userId: member.userId,
      });

      expect(response.status).toBe(200);
      expect(response.body.userId).toBe(friend.userId);

      const group = (await readGroup(member, id)).body;

      expect(capOf(group, friend.userId)).toBe(77_000);
      expect(capOf(group, member.userId)).toBe(250_000);
    });

    it('CAP-10: a path userId that is not a user in the group is 403, not a hint that the user exists', async () => {
      const { member, id } = await scene();

      for (const target of [GHOST, 'not-a-uuid']) {
        expectProblem(
          await setCap(member, id, target, { spendingCapVnd: 1 }),
          403,
          'cap-forbidden',
        );
      }
    });

    it('CAP-11: a member cannot change their own role through the cap request', async () => {
      const { member, owner, id } = await scene();

      await setCap(member, id, member.userId, {
        spendingCapVnd: 1,
        role: 'owner',
        status: 'active',
      });

      const group = (await readGroup(owner, id)).body;

      expect(group.ownerId).toBe(owner.userId);
      expect(
        group.members.find(
          (entry: { userId: string }) => entry.userId === member.userId,
        ).role,
      ).toBe('member');
    });
  });

  describe('who gets 404', () => {
    it('CAP-04: a non-member gets 404 group-not-found, even when they aim at their own id', async () => {
      const { stranger, member, id } = await scene();

      expectProblem(
        await setCap(stranger, id, member.userId, { spendingCapVnd: 1 }),
        404,
        'group-not-found',
      );
      expectProblem(
        await setCap(stranger, id, stranger.userId, { spendingCapVnd: 1 }),
        404,
        'group-not-found',
      );
    });

    it('CAP-04b: the answer for a stranger is the same for a real and a missing group', async () => {
      const { stranger, id } = await scene();

      const real = await setCap(stranger, id, stranger.userId, {
        spendingCapVnd: 1,
      });
      const missing = await setCap(stranger, GHOST, stranger.userId, {
        spendingCapVnd: 1,
      });
      const malformed = await setCap(stranger, 'not-a-uuid', stranger.userId, {
        spendingCapVnd: 1,
      });

      for (const response of [real, missing, malformed]) {
        expectProblem(response, 404, 'group-not-found');
      }

      const strip = (body: Record<string, unknown>) => {
        const { traceId: _traceId, instance: _instance, ...rest } = body;

        return JSON.stringify(rest);
      };

      expect(strip(missing.body)).toBe(strip(real.body));
      expect(strip(malformed.body)).toBe(strip(real.body));
    });

    it('CAP-07: a member who left gets 404 and cannot set a cap', async () => {
      const { member, owner, id } = await scene();

      expect(
        (
          await http()
            .post(`/api/v1/groups/${id}/leave`)
            .set('Authorization', member.bearer)
        ).status,
      ).toBe(204);

      expectProblem(
        await setCap(member, id, member.userId, { spendingCapVnd: 1 }),
        404,
        'group-not-found',
      );
      // The cap they had is kept (LEAVE-05).
      expect(capOf((await readGroup(owner, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it('INACT-06: an inactive owner gets 404 when setting their own cap', async () => {
      const { owner, id } = await scene();

      await store.setMemberStatus(id, owner.userId, 'inactive');

      expectProblem(
        await setCap(owner, id, owner.userId, { spendingCapVnd: 1 }),
        404,
        'group-not-found',
      );
    });
  });

  describe('the body', () => {
    it.each([
      ['negative', { spendingCapVnd: -1 }],
      ['above the limit', { spendingCapVnd: 1_000_000_001 }],
      ['a decimal', { spendingCapVnd: 100_000.5 }],
      ['a string', { spendingCapVnd: '100000' }],
      ['a missing field', {}],
      ['an array', [100_000]],
    ])(
      'CAP-05: %s is 400 invalid-request-body and nothing changes',
      async (_n, body) => {
        const { member, owner, id } = await scene();

        expectProblem(
          await setCap(member, id, member.userId, body),
          400,
          'invalid-request-body',
        );
        expect(capOf((await readGroup(owner, id)).body, member.userId)).toBe(
          250_000,
        );
      },
    );

    it('CAP-12: order of checks: stranger 404, then another member 403, then an invalid body 400', async () => {
      const { stranger, member, friend, id } = await scene();
      const bad = { spendingCapVnd: -1 };

      expect((await setCap(stranger, id, member.userId, bad)).status).toBe(404);
      expect((await setCap(friend, id, member.userId, bad)).status).toBe(403);
      expect((await setCap(member, id, member.userId, bad)).status).toBe(400);
    });
  });

  describe('authentication', () => {
    it('JWT-12: no token on the cap endpoint is 401 and nothing changes', async () => {
      const { member, owner, id } = await scene();

      const response = await http()
        .patch(`/api/v1/groups/${id}/members/${member.userId}/cap`)
        .send({ spendingCapVnd: 1 });

      expect(response.status).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(capOf((await readGroup(owner, id)).body, member.userId)).toBe(
        250_000,
      );
    });

    it('JWT-13: a garbage token on the cap endpoint is 401 and nothing changes', async () => {
      const { member, owner, id } = await scene();

      const response = await http()
        .patch(`/api/v1/groups/${id}/members/${member.userId}/cap`)
        .set('Authorization', 'Bearer not.a.jwt')
        .send({ spendingCapVnd: 1 });

      expectProblem(response, 401, 'unauthenticated');
      expect(capOf((await readGroup(owner, id)).body, member.userId)).toBe(
        250_000,
      );
    });
  });
});
