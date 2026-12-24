import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createTestApp,
  telemetryEventsOf,
} from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { measureRequestLifecycle } from '../../src/observability/request-lifecycle.js';

/**
 * The request lifecycle over HTTP: `request.opened` at the page-open boundary,
 * `plan.saved` at a successful Save, and the measurement between them.
 *
 * The stream these tests read is the application's own telemetry sink,
 * replaced by an in-memory one in the harness: the assertions are about the
 * events the running code actually emitted, not about a mock.
 */

const groupId = '660e8400-e29b-41d4-a716-446655440000';

const schedule = {
  days: [
    {
      date: '2026-12-20',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-20T08:00:00+07:00',
          endAt: '2026-12-20T09:30:00+07:00',
          selectedItems: [
            { itemId: 'item-001', quantity: 1, memberIds: ['owner-user'] },
          ],
        },
      ],
    },
  ],
};

describe('request lifecycle over HTTP', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;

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
      }),
    });
    store = app.get(InMemoryStore);
    groups = app.get<InMemoryGroupStore>(GROUP_STORE);

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: 2_000_000,
    });
    store.itemPrices.set(JSON.stringify(['place-001', 'item-001']), {
      placeId: 'place-001',
      itemId: 'item-001',
      unitPriceVnd: 100_000,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  const openRequest = (mode: 'agent' | 'manual' = 'agent') =>
    http()
      .post('/api/v1/request-lifecycle/opened')
      .set('Authorization', 'Bearer owner-token')
      .send({ mode });

  const createDraft = (body: Record<string, unknown>) =>
    http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send(body);

  const events = () => telemetryEventsOf(app);
  const named = (name: string) =>
    events().filter((event) => event.eventName === name);

  it('LC-01: opening an agent request emits one request.opened as agent', async () => {
    const response = await openRequest('agent');

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      requestId: expect.any(String),
      mode: 'agent',
    });

    const opened = named('request.opened');

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      eventName: 'request.opened',
      mode: 'agent',
      status: 'started',
      requestId: response.body.requestId,
      // The trusted system clock, not a client time.
      timestamp: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ),
    });
  });

  it('LC-02: opening a manual request emits request.opened as manual', async () => {
    const response = await openRequest('manual');

    expect(response.status).toBe(201);
    expect(named('request.opened')[0]).toMatchObject({
      mode: 'manual',
      requestId: response.body.requestId,
    });
  });

  it('LC-03: an unknown or missing mode is refused, and nothing is recorded', async () => {
    for (const body of [{ mode: 'robot' }, {}]) {
      const response = await http()
        .post('/api/v1/request-lifecycle/opened')
        .set('Authorization', 'Bearer owner-token')
        .send(body);

      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toMatch(
        /application\/problem\+json/,
      );
    }

    expect(named('request.opened')).toHaveLength(0);
  });

  it('LC-04: an unauthenticated open is refused and records nothing', async () => {
    const response = await http()
      .post('/api/v1/request-lifecycle/opened')
      .send({ mode: 'agent' });

    expect(response.status).toBe(401);
    expect(named('request.opened')).toHaveLength(0);
  });

  it('LC-05: two requests never share an id', async () => {
    const first = await openRequest('agent');
    const second = await openRequest('agent');

    expect(first.body.requestId).not.toBe(second.body.requestId);
    expect(named('request.opened')).toHaveLength(2);
  });

  it('LC-06: the request id is kept across draft creation and edits', async () => {
    const opened = await openRequest('agent');
    const requestId = opened.body.requestId as string;

    const created = await createDraft({
      schedule,
      groupId,
      requestId,
      mode: 'agent',
    });

    expect(created.status).toBe(201);
    const planId = created.body.planId as string;

    // Two edits: the plan's identity must not move.
    let etag = created.body.etag as string;

    for (let edit = 0; edit < 2; edit += 1) {
      const patched = await http()
        .patch(`/api/v1/plans/${planId}`)
        .set('Authorization', 'Bearer owner-token')
        .set('If-Match', etag)
        .send({ schedule });

      expect(patched.status).toBe(200);
      etag = patched.body.etag as string;
    }

    const stored = store.plans.get(planId);

    expect(stored?.requestId).toBe(requestId);
    expect(stored?.mode).toBe('agent');
    expect(stored?.currentRevisionNumber).toBe(3);
  });

  it('LC-07: a half lifecycle pair is refused', async () => {
    const opened = await openRequest('agent');

    const withoutMode = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
    });
    const withoutId = await createDraft({
      schedule,
      groupId,
      mode: 'agent',
    });
    const badMode = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode: 'robot',
    });

    for (const response of [withoutMode, withoutId, badMode]) {
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST_LIFECYCLE');
    }

    expect(store.plans.size).toBe(0);
  });

  it('LC-16: a manual request cannot create an agent plan', async () => {
    const opened = await openRequest('manual');

    // The defect found in Phase 3.2: the mode was taken from the body, so a
    // manual request could be stored as an agent one.
    const response = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode: 'agent',
    });

    expect(response.status).not.toBe(201);

    for (const plan of store.plans.values()) {
      expect(plan.mode).not.toBe('agent');
    }
  });

  it('LC-17: an agent request cannot create a manual plan', async () => {
    const opened = await openRequest('agent');

    const response = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode: 'manual',
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_REQUEST_LIFECYCLE');
    expect(store.plans.size).toBe(0);
  });

  it('LC-18: a request id the server never minted is refused', async () => {
    // Well-formed UUID, but no `request.opened` ever produced it.
    const fabricated = '99999999-9999-4999-8999-999999999999';

    const response = await createDraft({
      schedule,
      groupId,
      requestId: fabricated,
      mode: 'agent',
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_REQUEST_LIFECYCLE');
    expect(store.plans.size).toBe(0);
  });

  it('LC-19: one request cannot create two plans', async () => {
    const opened = await openRequest('agent');
    const body = {
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode: 'agent',
    };

    const first = await createDraft(body);
    const second = await createDraft(body);

    expect(first.status).toBe(201);
    // The second attempt is refused rather than silently binding a second plan
    // to the same request (the unique index makes it a conflict, not a race).
    expect(second.status).toBe(400);
    expect(store.plans.size).toBe(1);
  });

  it("LC-20: another user's request id is refused and looks unknown", async () => {
    const opened = await openRequest('agent');

    const response = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer member-token')
      .send({
        schedule,
        requestId: opened.body.requestId,
        mode: 'agent',
      });

    expect(response.status).toBe(400);
    // Not 403/404: an existing id of another user must be indistinguishable
    // from a fabricated one.
    expect(response.body.code).toBe('INVALID_REQUEST_LIFECYCLE');
    expect(store.plans.size).toBe(0);
  });

  it('LC-21: an invalid open mode is refused and records nothing', async () => {
    const before = named('request.opened').length;

    const response = await http()
      .post('/api/v1/request-lifecycle/opened')
      .set('Authorization', 'Bearer owner-token')
      .send({ mode: 'robot' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_MODE');
    expect(named('request.opened')).toHaveLength(before);
    expect(store.planningRequests.size).toBe(0);
  });

  /** Creates a draft, confirms it, and returns what Save needs. */
  async function savablePlan(mode: 'agent' | 'manual' = 'agent') {
    const opened = await openRequest(mode);
    const created = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode,
    });
    const planId = created.body.planId as string;
    const patched = await http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', created.body.etag)
      .send({ schedule });

    return {
      requestId: opened.body.requestId as string,
      planId,
      etag: patched.body.etag as string,
    };
  }

  const save = (planId: string, etag: string, key: string) =>
    http()
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', key)
      .set('If-Match', etag)
      .set('Content-Type', 'application/json');

  it('LC-08: a successful Save emits one plan.saved with the same id and mode', async () => {
    const plan = await savablePlan('manual');

    const response = await save(plan.planId, plan.etag, 'lc-08-key');

    expect(response.status).toBe(201);

    const saved = named('plan.saved');

    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      mode: 'manual',
      requestId: plan.requestId,
      planId: plan.planId,
      status: 'success',
    });
  });

  it('LC-09: a 412 stale revision does not emit plan.saved', async () => {
    const plan = await savablePlan();

    // A newer revision exists than the ETag Save is given.
    await http()
      .patch(`/api/v1/plans/${plan.planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', plan.etag)
      .send({ schedule });

    const response = await save(plan.planId, plan.etag, 'lc-09-key');

    expect(response.status).toBe(412);
    expect(named('plan.saved')).toHaveLength(0);
  });

  it('LC-10: a 409 conflict does not emit plan.saved', async () => {
    const plan = await savablePlan();

    // The same key with a different ETag is a reused key: a conflict.
    await save(plan.planId, plan.etag, 'lc-10-key');
    const patched = await http()
      .patch(`/api/v1/plans/${plan.planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', plan.etag)
      .send({ schedule });

    const before = named('plan.saved').length;
    const response = await save(plan.planId, patched.body.etag, 'lc-10-key');

    expect(response.status).toBe(409);
    expect(named('plan.saved')).toHaveLength(before);
  });

  it('LC-11: a validation rejection does not emit plan.saved', async () => {
    const opened = await openRequest('agent');
    const unconfirmed = await createDraft({
      schedule,
      groupId,
      requestId: opened.body.requestId,
      mode: 'agent',
    });

    // No PATCH: the agent's untouched draft has no confirmed places.
    const response = await save(
      unconfirmed.body.planId,
      unconfirmed.body.etag,
      'lc-11-key',
    );

    expect(response.status).toBe(409);
    expect(named('plan.saved')).toHaveLength(0);
  });

  it('LC-12: an idempotent replay does not add a second plan.saved', async () => {
    const plan = await savablePlan();

    const first = await save(plan.planId, plan.etag, 'lc-12-key');
    const replay = await save(plan.planId, plan.etag, 'lc-12-key');

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(named('plan.saved')).toHaveLength(1);
  });

  it('LC-13: a different key on an already-published revision adds no plan.saved', async () => {
    const plan = await savablePlan();

    await save(plan.planId, plan.etag, 'lc-13-first');
    const second = await save(plan.planId, plan.etag, 'lc-13-second');

    expect(second.status).toBe(200);
    expect(named('plan.saved')).toHaveLength(1);
  });

  it('LC-14: a draft with no request id emits no plan.saved but still saves', async () => {
    const created = await createDraft({ schedule, groupId });
    const patched = await http()
      .patch(`/api/v1/plans/${created.body.planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', created.body.etag)
      .send({ schedule });

    const response = await save(
      created.body.planId,
      patched.body.etag,
      'lc-14-key',
    );

    // An unmeasured request is not a failed one.
    expect(response.status).toBe(201);
    expect(named('plan.saved')).toHaveLength(0);
  });

  it('LC-15: the emitted pair measures one positive duration per mode', async () => {
    const agent = await savablePlan('agent');
    const manual = await savablePlan('manual');

    await save(agent.planId, agent.etag, 'lc-15-agent');
    await save(manual.planId, manual.etag, 'lc-15-manual');

    const report = measureRequestLifecycle(events());

    expect(report.excluded).toEqual([]);
    expect(report.measurements).toHaveLength(2);
    expect(
      report.measurements
        .map((entry) => entry.mode)
        .sort((a, b) => (a ?? '').localeCompare(b ?? '')),
    ).toEqual(['agent', 'manual']);
    expect(report.measurements.every((entry) => entry.durationMs > 0)).toBe(
      true,
    );
  });
});
