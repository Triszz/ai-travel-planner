import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelResponse,
} from '../../src/agent/port/model-provider.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
  InMemoryIdempotencyRepository,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import { CLOCK } from '../../src/common/clock.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { PRICED_ITEM_PROVIDER } from '../../src/plans/domain/priced-item-provider.js';
import { InMemoryPlanEditorRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-editor.repository.js';
import { InMemoryPlanRevisionRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPlanRepository } from '../../src/plans/repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPricedItemProvider } from '../../src/plans/repositories/in-memory/in-memory-priced-item.provider.js';
import { InMemoryPublicationRepository } from '../../src/plans/repositories/in-memory/in-memory-publication.repository.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import {
  PLAN_EDITOR_REPOSITORY,
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PLAN_RULE_SOURCES,
  PUBLICATION_REPOSITORY,
} from '../../src/plans/repositories/repository.tokens.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { MirroredShortlists } from '../support/create-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';
import { TestClock } from '../support/test-clock.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';

/**
 * The whole F5 path over HTTP for a group: collect, confirm, schedule, review,
 * Save. The model and the rule lookups are fixtures; authentication, the F4
 * loop, the shortlist workflow and the Save validator are the real ones.
 * Persistence is in memory, so this proves no PostgreSQL behaviour.
 */

const DATE = '2026-12-14';
const ITEM_PRICE_VND = 100_000;
const LOWEST_CAP_VND = 300_000;

const places = Array.from({ length: 10 }, (_, index) =>
  testPlace(`p${String(index + 1).padStart(3, '0')}`),
);
const candidates = places.slice(0, 9);

const scheduleFor = (memberIds: readonly string[], quantity = 1) => ({
  days: [
    {
      date: DATE,
      stops: [
        {
          placeId: 'p002',
          startAt: `${DATE}T11:00:00+07:00`,
          endAt: `${DATE}T12:00:00+07:00`,
          selectedItems: [{ itemId: 'p002-item', quantity, memberIds }],
        },
      ],
    },
  ],
});

const collection = (call: number): ModelResponse =>
  call === 1
    ? {
        kind: 'tool-calls',
        calls: [{ id: 'call-1', name: 'search_places', arguments: {} }],
      }
    : {
        kind: 'final',
        content: JSON.stringify({
          candidates: candidates.map(({ id }) => ({
            placeId: id,
            scores: { me: 7, m1: 6 },
            reasoning: {
              me: 'An indoor museum in the centre.',
              m1: 'An indoor museum in the centre.',
            },
          })),
        }),
      };

describe('F5 group shortlist through to Save', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let plans: InMemoryStore;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let groupId: string;
  let runId: string;
  let respond: (call: number) => ModelResponse;

  beforeEach(async () => {
    let modelCalls = 0;
    respond = collection;
    plans = new InMemoryStore();
    const store = {
      ...createCandidateWorkflowMemoryStore(),
      shortlists: new MirroredShortlists(plans),
    };
    for (const place of places) {
      const itemId = `${place.id}-item`;
      plans.itemPrices.set(JSON.stringify([place.id, itemId]), {
        placeId: place.id,
        itemId,
        unitPriceVnd: ITEM_PRICE_VND,
      });
    }
    const model: ModelProvider = {
      id: 'fake-model',
      complete: async () => respond(++modelCalls),
    };
    const created = await createAuthTestApp({
      overrides: [
        { token: AGENT_MODEL, value: model },
        {
          token: CLOCK,
          value: new TestClock(new Date(`${DATE}T08:00:00+07:00`)),
        },
        { token: PLACE_REPOSITORY, value: new InMemoryPlaceRepository(places) },
        { token: PLAN_RULE_SOURCES, value: createTestRuleSources({ places }) },
        {
          token: CANDIDATE_SHORTLIST_REPOSITORY,
          value: new InMemoryCandidateShortlistRepository(store),
        },
        {
          token: CANDIDATE_ITEM_REPOSITORY,
          value: new InMemoryCandidateItemRepository(store),
        },
        {
          token: IDEMPOTENCY_REPOSITORY,
          value: new InMemoryIdempotencyRepository(store),
        },
        // One store for every plan adapter: Save must read the plan and the
        // prices that scheduling wrote and used.
        { token: InMemoryStore, value: plans },
        { token: PLAN_REPOSITORY, value: new InMemoryPlanRepository(plans) },
        {
          token: PLAN_REVISION_REPOSITORY,
          value: new InMemoryPlanRevisionRepository(plans),
        },
        {
          token: PUBLICATION_REPOSITORY,
          value: new InMemoryPublicationRepository(plans),
        },
        {
          token: PLAN_EDITOR_REPOSITORY,
          value: new InMemoryPlanEditorRepository(plans),
        },
        {
          token: PRICED_ITEM_PROVIDER,
          value: new InMemoryPricedItemProvider(plans),
        },
      ],
    });
    app = created.app;
    close = created.close;
    owner = await registerUser(app, 'SaveOwner');
    member = await registerUser(app, 'SaveMember');
    groupId = randomUUID();
    created.groupStore.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: owner.userId,
    });
    created.groupStore.seedMember(groupId, {
      userId: owner.userId,
      role: 'owner',
      spendingCapVnd: 500_000,
    });
    created.groupStore.seedMember(groupId, {
      userId: member.userId,
      spendingCapVnd: LOWEST_CAP_VND,
    });
  });

  afterEach(async () => {
    await close();
  });

  const get = (path: string, user: RegisteredUser) =>
    request(app.getHttpServer())
      .get(`/api/v1${path}`)
      .set('Authorization', user.bearer);

  const patchPlan = (planId: string, etag: string, schedule: object) =>
    request(app.getHttpServer())
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', owner.bearer)
      .set('If-Match', etag)
      .send({ schedule });

  const save = (planId: string, etag: string, key: string) =>
    request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', owner.bearer)
      .set('If-Match', etag)
      .set('Idempotency-Key', key)
      .set('Content-Type', 'application/json');

  /** Collects, confirms and schedules for the group; returns the draft. */
  async function generateDraft() {
    const server = app.getHttpServer();
    const shortlist = await request(server)
      .post('/api/v1/planning-runs/shortlists')
      .set('Authorization', owner.bearer)
      .send({
        prompt: 'A museum day',
        date: DATE,
        hoursFrom: '09:00',
        hoursTo: '17:00',
        startingPoint: 'p001',
        groupId,
      });
    expect(shortlist.status, JSON.stringify(shortlist.body)).toBe(201);
    runId = shortlist.body.runId;

    const current = await get(`/planning-runs/${runId}/shortlist`, owner);
    const confirmed = await request(server)
      .post(`/api/v1/planning-runs/${runId}/shortlist/confirm`)
      .set('Authorization', owner.bearer)
      .set('If-Match', current.headers.etag as string)
      .set('Idempotency-Key', 'confirm-1')
      .send({});
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);

    respond = () => ({
      kind: 'final',
      content: JSON.stringify(scheduleFor(['me', 'm1'])),
    });
    const scheduled = await request(server)
      .post(`/api/v1/planning-runs/${runId}/schedule`)
      .set('Authorization', owner.bearer)
      .set('Idempotency-Key', 'schedule-1')
      .send({});
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(201);
    return scheduled.body as {
      planId: string;
      etag: string;
      revision: number;
      schedule: ReturnType<typeof scheduleFor>;
    };
  }

  async function expectHiddenFromMember(planId: string) {
    for (const path of [
      `/plans/${planId}`,
      `/planning-runs/${runId}/shortlist`,
      `/planning-runs/${runId}/schedule`,
    ]) {
      expect((await get(path, member)).status, path).toBe(404);
    }
    const published = await get(`/groups/${groupId}/publications`, member);
    expect(published.status).toBe(200);
    expect(JSON.stringify(published.body)).not.toContain(planId);
  }

  it('publishes to the group only after the owner reviews and saves', async () => {
    const draft = await generateDraft();
    expect(draft.revision).toBe(1);
    // The aliases the model used are stored as the real members.
    expect(
      draft.schedule.days[0]!.stops[0]!.selectedItems[0]!.memberIds,
    ).toEqual([owner.userId, member.userId]);
    await expectHiddenFromMember(draft.planId);

    // The agent's untouched draft cannot be saved.
    const early = await save(draft.planId, draft.etag, 'save-early');
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('PLACES_NOT_CONFIRMED');
    expect(plans.publications.size).toBe(0);

    const reviewed = await patchPlan(draft.planId, draft.etag, draft.schedule);
    expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200);
    expect(reviewed.body.revision).toBe(2);
    await expectHiddenFromMember(draft.planId);

    // The ETag from before the review no longer saves.
    const stale = await save(draft.planId, draft.etag, 'save-stale');
    expect(stale.status).toBe(412);
    expect(plans.publications.size).toBe(0);

    const etag = reviewed.headers.etag as string;
    const saved = await save(draft.planId, etag, 'save-1');
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect(saved.body).toMatchObject({
      planId: draft.planId,
      groupId,
      planRevision: 2,
      status: 'published',
      cost: {
        groupTotal: 2 * ITEM_PRICE_VND,
        lowestMemberSpendingCap: LOWEST_CAP_VND,
        withinGroupBudget: true,
        withinMemberCaps: true,
      },
    });

    const replay = await save(draft.planId, etag, 'save-1');
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body).toEqual(saved.body);
    expect(plans.publications.size).toBe(1);

    const published = await get(`/groups/${groupId}/publications`, member);
    expect(published.status).toBe(200);
    expect(JSON.stringify(published.body)).toContain(draft.planId);
    // Publishing shares the schedule, not the private shortlist behind it.
    expect(
      (await get(`/planning-runs/${runId}/shortlist`, member)).status,
    ).toBe(404);
  });

  it('refuses to save a reviewed plan that exceeds a member cap', async () => {
    const draft = await generateDraft();
    const edited = await patchPlan(
      draft.planId,
      draft.etag,
      scheduleFor([owner.userId, member.userId], 4),
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    const res = await save(
      draft.planId,
      edited.headers.etag as string,
      'save-over-cap',
    );
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BUDGET_EXCEEDED');
    expect(res.body.cost).toMatchObject({
      withinGroupBudget: true,
      withinMemberCaps: false,
    });
    expect(plans.publications.size).toBe(0);
    await expectHiddenFromMember(draft.planId);
  });
});
