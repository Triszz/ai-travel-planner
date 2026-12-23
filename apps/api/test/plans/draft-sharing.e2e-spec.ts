import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';

/**
 * M5-B Option B acceptance coverage against the real HTTP stack with two
 * distinct tokens. The grant is per plan and per active group member; Save is
 * still owner-only.
 *
 * Contract: docs/contract/GET-PATCH-plans-planId-draft-sharing-contract.md
 * and docs/contract/POST-plans-planId-save-contract.md.
 */

const PLAN_NOT_FOUND = 'urn:ai-travel-planner:problems:plan-not-found';
const REVISION_CONFLICT =
  'urn:ai-travel-planner:problems:plan-revision-conflict';
const GROUP_ID = '760e8400-e29b-41d4-a716-446655440001';
const OTHER_GROUP_ID = '760e8400-e29b-41d4-a716-446655440002';

const OWNER_TOKEN = 'owner-token';
const OWNER_UUID = 'owner-user';
const EDITOR_TOKEN = 'shared-editor-token';
const MEMBER_TOKEN = 'member-token';
const STRANGER_TOKEN = 'stranger-token';

const EDITOR_UUID = '770e8400-e29b-41d4-a716-446655440003';
const MEMBER_UUID = '770e8400-e29b-41d4-a716-446655440004';
const STRANGER_UUID = '770e8400-e29b-41d4-a716-446655440005';

const scheduleA = {
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-14T08:00:00+07:00',
          endAt: '2026-12-14T09:30:00+07:00',
          selectedItems: [
            { itemId: 'item-001', quantity: 1, memberIds: [OWNER_UUID] },
          ],
        },
      ],
    },
  ],
};

const scheduleB = {
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-14T08:00:00+07:00',
          endAt: '2026-12-14T09:30:00+07:00',
          selectedItems: [
            { itemId: 'item-001', quantity: 2, memberIds: [OWNER_UUID] },
          ],
        },
      ],
    },
  ],
};

describe('M5-B Option B — explicit per-plan draft sharing', () => {
  let app: INestApplication;
  let groups: InMemoryGroupStore;

  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    app = await createTestApp({
      ruleSources: createTestRuleSources({
        places: [
          testPlace('place-001', {
            menuItems: [
              {
                itemId: 'item-001',
                placeId: 'place-001',
                name: 'Ticket',
                kind: 'ticket',
                priceVnd: 100_000,
              },
            ],
          }),
        ],
        travelMinutes: () => 10,
        rainAt: () => 0,
      }),
    });

    groups = app.get<InMemoryGroupStore>(GROUP_STORE);
    groups.seedGroup(GROUP_ID, {
      totalBudgetVnd: 5_000_000,
      ownerId: OWNER_UUID,
    });
    groups.seedMember(GROUP_ID, { userId: OWNER_UUID, role: 'owner' });
    groups.seedMember(GROUP_ID, { userId: EDITOR_UUID });
    groups.seedMember(GROUP_ID, { userId: MEMBER_UUID });

    groups.seedGroup(OTHER_GROUP_ID, {
      totalBudgetVnd: 5_000_000,
      ownerId: STRANGER_UUID,
    });
    groups.seedMember(OTHER_GROUP_ID, { userId: STRANGER_UUID, role: 'owner' });
  });

  afterEach(async () => {
    await app.close();
  });

  async function createDraft(): Promise<string> {
    const response = await http()
      .post('/api/v1/plans')
      .set('Authorization', `Bearer ${OWNER_TOKEN}`)
      .send({ schedule: scheduleA, groupId: GROUP_ID })
      .expect(201);

    return response.body.planId as string;
  }

  function getDraft(planId: string, token: string) {
    return http()
      .get(`/api/v1/plans/${planId}`)
      .set('Authorization', `Bearer ${token}`);
  }

  function patchDraft(
    planId: string,
    etag: string,
    body: Record<string, unknown>,
    token: string,
  ) {
    return http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', etag)
      .send(body);
  }

  function grant(planId: string, userId: string, token = OWNER_TOKEN) {
    return http()
      .post(`/api/v1/plans/${planId}/editors`)
      .set('Authorization', `Bearer ${token}`)
      .send({ userId });
  }

  function revoke(planId: string, userId: string, token = OWNER_TOKEN) {
    return http()
      .delete(`/api/v1/plans/${planId}/editors/${userId}`)
      .set('Authorization', `Bearer ${token}`);
  }

  it('keeps an unshared draft private and refuses writes from non-owners', async () => {
    const planId = await createDraft();

    for (const token of [EDITOR_TOKEN, MEMBER_TOKEN, STRANGER_TOKEN]) {
      const read = await getDraft(planId, token).expect(404);
      expect(read.body.type).toBe(PLAN_NOT_FOUND);
    }

    const before = await getDraft(planId, OWNER_TOKEN).expect(200);
    const write = await patchDraft(
      planId,
      before.headers.etag,
      { schedule: scheduleB },
      EDITOR_TOKEN,
    ).expect(404);
    expect(write.body.type).toBe(PLAN_NOT_FOUND);
  });

  it('lets only the owner grant an eligible active group member', async () => {
    const planId = await createDraft();

    await grant(planId, EDITOR_UUID, EDITOR_TOKEN).expect(404);
    await grant(planId, EDITOR_UUID, MEMBER_TOKEN).expect(404);
    // MEMBER_UUID is an active member: granting them is allowed but does not grant EDITOR access.
    await grant(planId, STRANGER_UUID).expect(404);
    await grant(planId, OWNER_UUID).expect(400);

    const forged = await http()
      .post(`/api/v1/plans/${planId}/editors`)
      .set('Authorization', `Bearer ${OWNER_TOKEN}`)
      .send({
        userId: EDITOR_UUID,
        ownerId: '770e8400-e29b-41d4-a716-446655440001',
        role: 'owner',
      })
      .expect(400);
    expect(forged.body.type).toBe(
      'urn:ai-travel-planner:problems:unknown-field',
    );

    const first = await grant(planId, EDITOR_UUID).expect(201);
    expect(first.headers.location).toBe(
      `/api/v1/plans/${planId}/editors/${EDITOR_UUID}`,
    );
    expect(first.body).toEqual({
      planId,
      userId: EDITOR_UUID,
      createdAt: expect.any(String),
    });

    await grant(planId, EDITOR_UUID).expect(201);

    const list = await http()
      .get(`/api/v1/plans/${planId}/editors`)
      .set('Authorization', `Bearer ${OWNER_TOKEN}`)
      .expect(200);
    expect(list.body.planId).toBe(planId);
    expect(list.body.editors[0]?.userId).toBe(EDITOR_UUID);

    await http()
      .get(`/api/v1/plans/${planId}/editors`)
      .set('Authorization', `Bearer ${EDITOR_TOKEN}`)
      .expect(404);
  });

  it('lets a granted member read and edit the same revision, and the owner observes it', async () => {
    const planId = await createDraft();
    await grant(planId, EDITOR_UUID).expect(201);

    const editorRead = await getDraft(planId, EDITOR_TOKEN).expect(200);
    const ownerRead = await getDraft(planId, OWNER_TOKEN).expect(200);
    expect(editorRead.headers.etag).toBe(ownerRead.headers.etag);

    const edit = await patchDraft(
      planId,
      editorRead.headers.etag,
      { schedule: scheduleB },
      EDITOR_TOKEN,
    ).expect(200);
    expect(edit.headers.etag).not.toBe(ownerRead.headers.etag);

    const ownerAfter = await getDraft(planId, OWNER_TOKEN).expect(200);
    expect(ownerAfter.headers.etag).toBe(edit.headers.etag);
    expect(ownerAfter.body.schedule).toEqual(scheduleB);

    await getDraft(planId, MEMBER_TOKEN).expect(404);
    await getDraft(planId, STRANGER_TOKEN).expect(404);
  });

  it('revokes immediately and refuses further reads and writes', async () => {
    const planId = await createDraft();
    await grant(planId, EDITOR_UUID).expect(201);
    const shared = await getDraft(planId, EDITOR_TOKEN).expect(200);

    await revoke(planId, EDITOR_UUID).expect(204);
    await getDraft(planId, EDITOR_TOKEN).expect(404);
    await patchDraft(
      planId,
      shared.headers.etag,
      { schedule: scheduleB },
      EDITOR_TOKEN,
    ).expect(404);
  });

  it('removes access when the grantee leaves the group', async () => {
    const planId = await createDraft();
    await grant(planId, EDITOR_UUID).expect(201);
    await getDraft(planId, EDITOR_TOKEN).expect(200);

    await groups.setMemberStatus(GROUP_ID, EDITOR_UUID, 'inactive');

    await getDraft(planId, EDITOR_TOKEN).expect(404);
  });

  it('never lets a shared editor save or change grants', async () => {
    const planId = await createDraft();
    await grant(planId, EDITOR_UUID).expect(201);
    const shared = await getDraft(planId, EDITOR_TOKEN).expect(200);

    await http()
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', `Bearer ${EDITOR_TOKEN}`)
      .set('Idempotency-Key', 'editor-save-attempt')
      .set('If-Match', shared.headers.etag)
      .set('Content-Type', 'application/json')
      .expect(404);

    await grant(planId, MEMBER_UUID, EDITOR_TOKEN).expect(404);
    await revoke(planId, EDITOR_UUID, EDITOR_TOKEN).expect(404);
    await getDraft(planId, EDITOR_TOKEN).expect(200);
  });

  it('warns on a stale shared edit without silently overwriting', async () => {
    const planId = await createDraft();
    await grant(planId, EDITOR_UUID).expect(201);

    const base = await getDraft(planId, EDITOR_TOKEN).expect(200);
    await patchDraft(
      planId,
      base.headers.etag,
      { schedule: scheduleB },
      EDITOR_TOKEN,
    ).expect(200);

    const conflict = await patchDraft(
      planId,
      base.headers.etag,
      { schedule: scheduleA },
      OWNER_TOKEN,
    ).expect(412);
    expect(conflict.body.type).toBe(REVISION_CONFLICT);
    expect(conflict.headers.etag).toBeDefined();
    expect(conflict.headers.etag).not.toBe(base.headers.etag);

    const current = await getDraft(planId, OWNER_TOKEN).expect(200);
    expect(current.body.schedule).toEqual(scheduleB);
    await patchDraft(
      planId,
      current.headers.etag,
      { schedule: scheduleA },
      OWNER_TOKEN,
    ).expect(200);
  });
});
