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
  type CandidateWorkflowMemoryStore,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';
import { testPlace } from '../support/rule-sources.js';

/**
 * Acceptance tests for F5 Stage 1 over HTTP. Only the model is fake: the F4
 * collection loop, its tools and its validator are the real ones. Persistence
 * is in memory, so PostgreSQL rollback is not proven here.
 */

const URL = '/api/v1/planning-runs/shortlists';
const groupId = '660e8400-e29b-41d4-a716-446655440000';
const placeIds = Array.from(
  { length: 13 },
  (_, index) => `p${String(index + 1).padStart(3, '0')}`,
);

const intent = {
  prompt: 'A museum day',
  date: '2026-12-14',
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
  amountVnd: 1_000_000,
};
// A group request is limited by the group budget and must not name an amount.
const groupIntent = { ...intent, amountVnd: undefined, groupId };

const search = (id: string): ModelResponse => ({
  kind: 'tool-calls',
  calls: [{ id, name: 'search_places', arguments: {} }],
});

function answer(
  ids: readonly string[],
  aliases: readonly string[] = ['me'],
): ModelResponse {
  return {
    kind: 'final',
    content: JSON.stringify({
      candidates: ids.map((placeId) => ({
        placeId,
        scores: Object.fromEntries(aliases.map((alias) => [alias, 7])),
        reasoning: Object.fromEntries(
          aliases.map((alias) => [alias, 'An indoor museum in the centre.']),
        ),
      })),
    }),
  };
}

describe('F5 POST /api/v1/planning-runs/shortlists', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let groups: InMemoryGroupStore;
  let store: CandidateWorkflowMemoryStore;
  let owner: RegisteredUser;
  let respond: (call: number) => ModelResponse;
  let modelCalls: number;

  beforeEach(async () => {
    modelCalls = 0;
    respond = (call) =>
      call === 1 ? search('call-1') : answer(placeIds.slice(0, 9).reverse());
    store = createCandidateWorkflowMemoryStore();

    const model: ModelProvider = {
      id: 'fake-model',
      complete: async () => respond(++modelCalls),
    };
    const created = await createAuthTestApp({
      overrides: [
        { token: AGENT_MODEL, value: model },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository(
            placeIds.map((id) => testPlace(id)),
          ),
        },
        {
          token: CANDIDATE_SHORTLIST_REPOSITORY,
          value: new InMemoryCandidateShortlistRepository(store),
        },
        {
          token: CANDIDATE_ITEM_REPOSITORY,
          value: new InMemoryCandidateItemRepository(store),
        },
      ],
    });
    app = created.app;
    close = created.close;
    groups = created.groupStore;
    owner = await registerUser(app, 'ShortlistOwner');
  });

  afterEach(async () => {
    await close();
  });

  const create = (body: object = intent, bearer = owner.bearer) =>
    request(app.getHttpServer())
      .post(URL)
      .set('Authorization', bearer)
      .send(body);

  function expectNothingStored() {
    expect(store.shortlists.size).toBe(0);
    expect(store.items.size).toBe(0);
  }

  it('stores a READY shortlist from real tool evidence', async () => {
    const res = await create();

    expect(res.status).toBe(201);
    expect(res.headers.etag).toBe(res.body.etag);
    expect(res.body).toMatchObject({
      status: 'READY',
      stage: 'COLLECTION',
      version: 1,
      shortlist: { count: 9 },
      budget: { toolCallsUsed: 1, repairRoundsUsed: 0 },
    });
    expect(res.body.budget.executionMsUsed).toEqual(expect.any(Number));
    // The server orders candidates; the model answered in reverse.
    expect(
      res.body.shortlist.candidates.map(
        (candidate: { placeId: string; ordinal: number }) => [
          candidate.placeId,
          candidate.ordinal,
        ],
      ),
    ).toEqual(placeIds.slice(0, 9).map((id, index) => [id, index + 1]));
    expect(res.body.shortlist.candidates[0]).toMatchObject({
      selection: true,
      pinned: false,
      scores: { me: 7 },
      provenance: {
        hash: expect.any(String),
        references: [expect.objectContaining({ tool: 'search_places' })],
      },
    });
    expect(store.items.size).toBe(9);
  });

  it('returns a shortlist its owner can read and confirm, and nobody else', async () => {
    const created = await create();
    const url = `/api/v1/planning-runs/${created.body.runId}/shortlist`;
    const stranger = await registerUser(app, 'Stranger');

    const read = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', owner.bearer);
    expect(read.status).toBe(200);
    expect(read.headers.etag).toBe(created.headers.etag);
    expect(read.body.shortlist).toEqual(created.body.shortlist);

    const foreign = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', stranger.bearer);
    expect(foreign.status).toBe(404);

    const confirmed = await request(app.getHttpServer())
      .post(`${url}/confirm`)
      .set('Authorization', owner.bearer)
      .set('If-Match', created.headers.etag as string)
      .set('Idempotency-Key', 'confirm-1')
      .send({});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.status).toBe('CONFIRMED');
  });

  it('scores every active member of the group', async () => {
    const member = await registerUser(app, 'Member');
    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: owner.userId,
    });
    groups.seedMember(groupId, { userId: owner.userId, role: 'owner' });
    groups.seedMember(groupId, { userId: member.userId });
    respond = (call) =>
      call === 1
        ? search('call-1')
        : answer(placeIds.slice(0, 8), ['me', 'm1']);

    const res = await create(groupIntent);

    expect(res.status).toBe(201);
    expect(res.body.shortlist.candidates[0].scores).toEqual({ me: 7, m1: 7 });
    expect([...store.shortlists.values()][0]).toMatchObject({
      ownerId: owner.userId,
      groupId,
    });
  });

  it('starts a new run on every call', async () => {
    respond = (call) =>
      call % 2 === 1 ? search(`call-${call}`) : answer(placeIds.slice(0, 8));

    const first = await create();
    const second = await create();

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.runId).not.toBe(first.body.runId);
    expect(store.shortlists.size).toBe(2);
  });

  it.each([
    ['7 candidates', placeIds.slice(0, 7)],
    ['13 candidates', placeIds],
    ['an invented place', [...placeIds.slice(0, 8), 'p999']],
  ])('rejects %s with 422 and stores nothing', async (_name, ids) => {
    respond = (call) => (call === 1 ? search('call-1') : answer(ids));

    const res = await create();

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SHORTLIST_INVALID');
    expectNothingStored();
  });

  it('reports a provider failure as 502 and stores nothing', async () => {
    respond = () => ({ kind: 'error', message: 'UNAVAILABLE' });

    const res = await create();

    expect(res.status).toBe(502);
    expect(res.body.code).toBe('AGENT_RUN_FAILED');
    expectNothingStored();
  });

  it('reports an exhausted tool budget as 409 and stores nothing', async () => {
    respond = (call) => search(`call-${call}`);

    const res = await create();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SHORTLIST_COLLECTION_FAILED');
    expectNothingStored();
  });

  it.each([
    'userId',
    'ownerId',
    'runId',
    'candidates',
    'scores',
    'reasoning',
    'provenance',
    'status',
  ])('rejects a client-supplied %s before any model call', async (field) => {
    const res = await create({ ...intent, [field]: 'forged' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNKNOWN_FIELD');
    expect(modelCalls).toBe(0);
    expectNothingStored();
  });

  it('rejects an individual request without an amount before any model call', async () => {
    const res = await create({ ...intent, amountVnd: undefined });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AMOUNT');
    expect(modelCalls).toBe(0);
    expectNothingStored();
  });

  it('requires authentication', async () => {
    const res = await request(app.getHttpServer()).post(URL).send(intent);

    expect(res.status).toBe(401);
    expect(modelCalls).toBe(0);
  });

  it('hides a group the caller does not belong to', async () => {
    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'someone-else',
    });

    const res = await create(groupIntent);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('GROUP_NOT_FOUND');
    expect(modelCalls).toBe(0);
    expectNothingStored();
  });
});
