import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';

/** Contract: docs/contract/groups-contract.md, section 3 (GRP-*, LEAVE-*, INACT-*, JWT-08). */

const GHOST = '550e8400-e29b-41d4-a716-446655440000';
const PROBLEM = 'urn:ai-travel-planner:problems:';

describe('groups', () => {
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

  async function createGroup(
    owner: RegisteredUser,
    body: Record<string, unknown> = {
      name: 'Saigon weekend',
      totalBudgetVnd: 4_000_000,
    },
  ) {
    const response = await http()
      .post('/api/v1/groups')
      .set('Authorization', owner.bearer)
      .send(body);

    expect(response.status).toBe(201);

    return response.body as { id: string };
  }

  /** A group with an owner, one member (cap 250000) and one stranger. */
  async function scene() {
    const owner = await registerUser(app, 'Owner');
    const member = await registerUser(app, 'Member');
    const stranger = await registerUser(app, 'Stranger');
    const { id } = await createGroup(owner);

    store.seedMember(id, { userId: member.userId, spendingCapVnd: 250_000 });

    return { owner, member, stranger, id };
  }

  const get = (user: RegisteredUser, id: string) =>
    http().get(`/api/v1/groups/${id}`).set('Authorization', user.bearer);
  const patch = (user: RegisteredUser, id: string, body: unknown) =>
    http()
      .patch(`/api/v1/groups/${id}`)
      .set('Authorization', user.bearer)
      .send(body as object);
  const leave = (user: RegisteredUser, id: string, body?: unknown) => {
    const call = http()
      .post(`/api/v1/groups/${id}/leave`)
      .set('Authorization', user.bearer);

    return body === undefined ? call : call.send(body as object);
  };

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
    it('GRP-01: 201, the caller is the owner and an active member without a cap', async () => {
      const owner = await registerUser(app, 'Linh');

      const response = await http()
        .post('/api/v1/groups')
        .set('Authorization', owner.bearer)
        .send({ name: '  Saigon weekend ', totalBudgetVnd: 4_000_000 });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        name: 'Saigon weekend',
        totalBudgetVnd: 4_000_000,
        ownerId: owner.userId,
        members: [
          {
            userId: owner.userId,
            displayName: 'Linh',
            role: 'owner',
            status: 'active',
            spendingCapVnd: null,
          },
        ],
      });
    });

    it('GRP-01b: the owner cannot be chosen by the client', async () => {
      const owner = await registerUser(app, 'Owner');
      const other = await registerUser(app, 'Other');

      const response = await http()
        .post('/api/v1/groups')
        .set('Authorization', owner.bearer)
        .send({ name: 'Trip', totalBudgetVnd: 1000, ownerId: other.userId });

      expect(response.status).toBe(201);
      expect(response.body.ownerId).toBe(owner.userId);
    });

    it.each([
      ['a total of 0', { name: 'Trip', totalBudgetVnd: 0 }],
      ['a negative total', { name: 'Trip', totalBudgetVnd: -5 }],
      ['a decimal total', { name: 'Trip', totalBudgetVnd: 10.5 }],
      ['a string total', { name: 'Trip', totalBudgetVnd: '1000' }],
      [
        'a total of 1_000_000_001',
        { name: 'Trip', totalBudgetVnd: 1_000_000_001 },
      ],
      ['no total', { name: 'Trip' }],
      ['no name', { totalBudgetVnd: 1000 }],
      ['a blank name', { name: '   ', totalBudgetVnd: 1000 }],
      ['an 81 character name', { name: 'a'.repeat(81), totalBudgetVnd: 1000 }],
    ])(
      'GRP-04: %s is 400 invalid-request-body and creates nothing',
      async (_label, body) => {
        const owner = await registerUser(app, 'Owner');
        const before = store.size;

        const response = await http()
          .post('/api/v1/groups')
          .set('Authorization', owner.bearer)
          .send(body);

        expectProblem(response, 400, 'invalid-request-body');
        expect(store.size).toBe(before);
      },
    );

    it('GRP-05: a total of exactly 1_000_000_000 is accepted', async () => {
      const owner = await registerUser(app, 'Owner');

      const response = await http()
        .post('/api/v1/groups')
        .set('Authorization', owner.bearer)
        .send({ name: 'Trip', totalBudgetVnd: 1_000_000_000 });

      expect(response.status).toBe(201);
    });

    it('JWT-08: an invalid token creates no group', async () => {
      const before = store.size;

      const response = await http()
        .post('/api/v1/groups')
        .set('Authorization', 'Bearer not-a-token')
        .send({ name: 'Trip', totalBudgetVnd: 1000 });

      expect(response.status).toBe(401);
      expect(store.size).toBe(before);
    });
  });

  describe('list', () => {
    const list = (user: RegisteredUser) =>
      http().get('/api/v1/groups').set('Authorization', user.bearer);

    it('LIST-01: a caller sees only their own active groups, with their own role and cap', async () => {
      const { owner, member, stranger, id } = await scene();
      const second = await createGroup(owner, {
        name: 'Second trip',
        totalBudgetVnd: 9_000_000,
      });

      const mine = await list(member);

      expect(mine.status).toBe(200);
      expect(mine.body).toEqual([
        {
          id,
          name: 'Saigon weekend',
          totalBudgetVnd: 4_000_000,
          ownerId: owner.userId,
          userId: member.userId,
          memberRole: 'member',
          spendingCapVnd: 250_000,
          activeMemberCount: 2,
        },
      ]);

      const ownerGroups = (await list(owner)).body as Array<{
        id: string;
        memberRole: string;
      }>;

      expect(ownerGroups.map((group) => group.id).sort()).toEqual(
        [id, second.id].sort(),
      );
      expect(ownerGroups.every((group) => group.memberRole === 'owner')).toBe(
        true,
      );
      // Another user's groups are not in a stranger's answer.
      expect((await list(stranger)).body).toEqual([]);
    });

    it('LIST-02: a group the caller left is no longer listed', async () => {
      const { member, id } = await scene();

      expect((await leave(member, id)).status).toBe(204);
      expect((await list(member)).body).toEqual([]);
    });

    it('LIST-03: the answer never contains an email, a password hash or an invite token', async () => {
      const { owner } = await scene();
      const invite = await http()
        .post(`/api/v1/groups/${(await list(owner)).body[0].id}/invites`)
        .set('Authorization', owner.bearer);
      const text = JSON.stringify((await list(owner)).body);

      expect(invite.status).toBe(201);
      expect(text).not.toContain('@example.com');
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain(invite.body.token);
    });

    it('LIST-04: a userId in the query is ignored; the session decides', async () => {
      const { owner, member } = await scene();

      const response = await http()
        .get(`/api/v1/groups?userId=${owner.userId}`)
        .set('Authorization', member.bearer);

      // The member's own answer, not the owner's groups.
      expect(response.status).toBe(200);
      expect(
        (response.body as Array<{ ownerId: string }>).every(
          (group) => group.ownerId === owner.userId,
        ),
      ).toBe(true);
      expect(response.body).toHaveLength(1);
    });
  });

  describe('read', () => {
    it('GRP-02c: a member sees the group with every member, owner first, caps included', async () => {
      const { owner, member, id } = await scene();

      const response = await get(member, id);

      expect(response.status).toBe(200);
      expect(response.body.members).toEqual([
        {
          userId: owner.userId,
          displayName: 'Owner',
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
        },
        {
          userId: member.userId,
          displayName: 'Member',
          role: 'member',
          status: 'active',
          spendingCapVnd: 250_000,
        },
      ]);
    });

    it('GRP-02: a stranger gets 404 group-not-found', async () => {
      const { stranger, id } = await scene();

      expectProblem(await get(stranger, id), 404, 'group-not-found');
    });

    it('GRP-02b: a stranger cannot tell a real group from one that does not exist', async () => {
      const { stranger, id } = await scene();

      const real = await get(stranger, id);
      const unknown = await get(stranger, GHOST);

      const pick = ({ status, body }: request.Response) => ({
        status,
        type: body.type,
        code: body.code,
        title: body.title,
        detail: body.detail,
      });

      expect(pick(unknown)).toEqual(pick(real));
    });

    it('GRP-02d: the response never contains an email address or a password hash', async () => {
      const { owner, id } = await scene();

      const text = JSON.stringify((await get(owner, id)).body);

      expect(text).not.toContain('@example.com');
      expect(text).not.toContain('passwordHash');
    });

    it.each([
      ['GET', (user: RegisteredUser) => get(user, 'not-a-uuid')],
      [
        'PATCH',
        (user: RegisteredUser) =>
          patch(user, 'not-a-uuid', { totalBudgetVnd: 5 }),
      ],
      ['leave', (user: RegisteredUser) => leave(user, 'not-a-uuid')],
    ])(
      'GRP-11: %s with a malformed groupId is 404 group-not-found',
      async (_label, call) => {
        const owner = await registerUser(app, 'Owner');

        expectProblem(await call(owner), 404, 'group-not-found');
      },
    );
  });

  describe('change the total', () => {
    it('GRP-09: the owner changes the total; a member sees the new value; nothing else changes', async () => {
      const { owner, member, id } = await scene();

      const response = await patch(owner, id, {
        totalBudgetVnd: 6_000_000,
        name: 'Renamed',
        ownerId: member.userId,
      });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        totalBudgetVnd: 6_000_000,
        name: 'Saigon weekend',
        ownerId: owner.userId,
      });
      expect((await get(member, id)).body.totalBudgetVnd).toBe(6_000_000);
    });

    it('GRP-03: a member who is not the owner gets 403 owner-only', async () => {
      const { member, id } = await scene();

      expectProblem(
        await patch(member, id, { totalBudgetVnd: 5 }),
        403,
        'owner-only',
      );
    });

    it('GRP-07: the owner can set exactly 1_000_000_000', async () => {
      const { owner, id } = await scene();

      expect(
        (await patch(owner, id, { totalBudgetVnd: 1_000_000_000 })).status,
      ).toBe(200);
    });

    it.each([
      ['1_000_000_001', { totalBudgetVnd: 1_000_000_001 }],
      ['0', { totalBudgetVnd: 0 }],
      ['a string', { totalBudgetVnd: '5' }],
      ['no total', {}],
    ])(
      'GRP-06: a total of %s is 400 and the old total stays',
      async (_label, body) => {
        const { owner, id } = await scene();

        expectProblem(
          await patch(owner, id, body),
          400,
          'invalid-request-body',
        );
        expect((await get(owner, id)).body.totalBudgetVnd).toBe(4_000_000);
      },
    );

    it('GRP-10: the checks run in order: stranger 404, then member 403, then the body 400', async () => {
      const { owner, member, stranger, id } = await scene();
      const bad = { totalBudgetVnd: 'x' };

      expectProblem(await patch(stranger, id, bad), 404, 'group-not-found');
      expectProblem(await patch(member, id, bad), 403, 'owner-only');
      expectProblem(await patch(owner, id, bad), 400, 'invalid-request-body');
    });
  });

  describe('leave', () => {
    it('LEAVE-01: a member leaves: 204, and from then on the group is 404 for them', async () => {
      const { member, id } = await scene();

      expect((await leave(member, id)).status).toBe(204);
      expectProblem(await get(member, id), 404, 'group-not-found');
    });

    it('LEAVE-05: the others still see the member as inactive, with role and cap kept', async () => {
      const { owner, member, id } = await scene();

      await leave(member, id);

      const entry = (await get(owner, id)).body.members.find(
        (candidate: { userId: string }) => candidate.userId === member.userId,
      );

      expect(entry).toMatchObject({
        role: 'member',
        status: 'inactive',
        spendingCapVnd: 250_000,
      });
    });

    it('LEAVE-02: the owner cannot leave: 409 owner-must-transfer, and stays the active owner', async () => {
      const { owner, id } = await scene();

      expectProblem(await leave(owner, id), 409, 'owner-must-transfer');

      const body = (await get(owner, id)).body;

      expect(body.ownerId).toBe(owner.userId);
      expect(body.members[0]).toMatchObject({
        role: 'owner',
        status: 'active',
      });
    });

    it('LEAVE-08: the owner cannot leave even as the only member', async () => {
      const owner = await registerUser(app, 'Solo');
      const { id } = await createGroup(owner);

      expectProblem(await leave(owner, id), 409, 'owner-must-transfer');
    });

    it('LEAVE-09: after a refused leave the owner can still change the total', async () => {
      const { owner, id } = await scene();

      await leave(owner, id);

      expect(
        (await patch(owner, id, { totalBudgetVnd: 7_000_000 })).status,
      ).toBe(200);
    });

    it('LEAVE-03: a stranger gets 404 group-not-found', async () => {
      const { stranger, id } = await scene();

      expectProblem(await leave(stranger, id), 404, 'group-not-found');
    });

    it('LEAVE-04: leaving twice: 204, then 404', async () => {
      const { member, id } = await scene();

      expect((await leave(member, id)).status).toBe(204);
      expectProblem(await leave(member, id), 404, 'group-not-found');
    });

    it('LEAVE-10: a member who sends a body gets 400 and stays a member', async () => {
      const { member, id } = await scene();

      expectProblem(
        await leave(member, id, { reason: 'bye' }),
        400,
        'invalid-request-body',
      );
      expect((await get(member, id)).status).toBe(200);
    });

    it('LEAVE-12: an owner who sends a body gets 400 (the body is checked before the owner rule)', async () => {
      const { owner, id } = await scene();

      expectProblem(
        await leave(owner, id, { reason: 'bye' }),
        400,
        'invalid-request-body',
      );
    });

    it('LEAVE-13: a stranger who sends a body gets 404 (membership is checked first)', async () => {
      const { stranger, id } = await scene();

      expectProblem(
        await leave(stranger, id, { reason: 'x' }),
        404,
        'group-not-found',
      );
    });
  });

  describe('inactive members and owners', () => {
    it('INACT-01: an inactive member reads nothing: 404', async () => {
      const { member, id } = await scene();

      await store.setMemberStatus(id, member.userId, 'inactive');

      expectProblem(await get(member, id), 404, 'group-not-found');
    });

    it('INACT-03: an inactive owner reads nothing: 404', async () => {
      const { owner, id } = await scene();

      await store.setMemberStatus(id, owner.userId, 'inactive');

      expectProblem(await get(owner, id), 404, 'group-not-found');
    });

    it('INACT-04: an inactive owner cannot change the total: 404, not 403', async () => {
      const { owner, id } = await scene();

      await store.setMemberStatus(id, owner.userId, 'inactive');

      expectProblem(
        await patch(owner, id, { totalBudgetVnd: 5 }),
        404,
        'group-not-found',
      );
    });

    it('INACT-08: an inactive owner cannot leave either: 404', async () => {
      const { owner, id } = await scene();

      await store.setMemberStatus(id, owner.userId, 'inactive');

      expectProblem(await leave(owner, id), 404, 'group-not-found');
    });
  });
});
