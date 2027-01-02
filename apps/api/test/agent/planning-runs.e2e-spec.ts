import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../../src/agent/port/model-provider.js';
import {
  COLLECTION_DISALLOWED_TOOL_NAMES,
  COLLECTION_TOOL_NAMES,
} from '../../src/agent/collection/collection-tools.js';
import { SEVEN_TOOL_NAMES } from '../../src/agent/tools/registry.js';
import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';
import {
  collectionModelResponses,
  collectionResponseJson,
} from '../support/collection-model-fixture.js';
import { InMemoryPlanningRunRepository } from '../../src/planning-runs/in-memory-planning-run.repository.js';
import { PLANNING_RUN_REPOSITORY } from '../../src/planning-runs/planning-run.repository.js';
import { testPlace } from '../support/rule-sources.js';

const DATE = '2026-12-14';

let keySeq = 0;

/** A distinct deterministic key for each independent logical operation. */
const nextKey = (): string => `e2e-planning-${++keySeq}`;

const COLLECTION_PLACE_IDS = [
  'p001',
  'p002',
  'p003',
  'p004',
  'p005',
  'p006',
  'p007',
  'p008',
] as const;

/**
 * A valid collection-stage response: 8 tool-grounded, eligible candidates with
 * exact active-alias score/reasoning coverage. No schedule keys (`days`,
 * `stops`, ...) are allowed in this stage (`collection-response.ts`).
 * Stage 1 responses must also be grounded in an observed `search_places` tool
 * result, so the fake model emits `collectionModelResponses` before returning
 * this payload.
 */
const validCollection = collectionResponseJson(['me']);

/** The planning intent every request needs, on top of its own fields. */
const intent = {
  prompt: 'A museum day',
  date: DATE,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

describe('POST /api/v1/planning-runs', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let groups: InMemoryGroupStore;
  let script: ModelResponse[];
  let modelRequests: ModelRequest[];
  let defaultTurn: number;

  beforeAll(async () => {
    script = [];
    modelRequests = [];
    defaultTurn = 0;

    const fake: ModelProvider = {
      id: 'fake-model',
      complete: async (request_) => {
        modelRequests.push(request_);
        // Default to a two-turn grounded collection exchange unless the test
        // supplies an explicit script; Stage 1 requires an observed
        // search_places tool result before any candidate response.
        const fallback = collectionModelResponses(['me']);
        return script.shift() ?? fallback[Math.min(defaultTurn++, 1)];
      },
    };

    const created = await createAuthTestApp({
      // PostgreSQL is unavailable in this harness; use eligible in-memory
      // places so the real collection validator can ground all 8 candidates.
      overrides: [
        { token: AGENT_MODEL, value: fake },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository(
            COLLECTION_PLACE_IDS.map((id) => testPlace(id)),
          ),
        },
      ],
    });

    app = created.app;
    close = created.close;
    groups = created.groupStore;
  });

  afterAll(async () => {
    await close();
  });

  beforeEach(() => {
    script = [];
    modelRequests = [];
    defaultTurn = 0;
  });

  async function token(): Promise<string> {
    const { bearer } = await registerUser(app, 'AgentUser');

    return bearer;
  }

  it('EP-01: an unauthenticated request is rejected', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .send(intent);

    expect(response.status).toBe(401);
  });

  it('EP-02: a valid request returns a private candidate draft, never a false completion', async () => {
    // Collection provenance is built only from observed successful tool
    // results, so the model must actually call search_places before returning
    // its grounded candidate list.
    script = [...collectionModelResponses(['me'])];

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    expect(response.status).toBe(201);
    // The real collection validator ran: 8 tool-grounded candidates with
    // provenance and eligibility, never a fabricated schedule.
    expect(response.body.draft).toBeTruthy();
    expect(response.body.draft.candidates).toHaveLength(
      COLLECTION_PLACE_IDS.length,
    );
    expect(response.body.draft.provenance).toBeTruthy();
    expect(
      response.body.draft.provenance.p001.references.length,
    ).toBeGreaterThan(0);
    expect(response.body.draft.eligibilityByPlace.p001).toBe(true);
    expect(response.body.status).toBe('completed');
    expect(response.body.validated).toBe(true);
    expect(response.body.warnings).toEqual([]);
    expect(response.body.draft).not.toHaveProperty('days');
    expect(response.body.draft).not.toHaveProperty('stops');
  });

  it('EP-03: the session user reaches the tool context, not a body field', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send({ ...intent, userId: 'someone-else' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
  });

  it('EP-04: a missing prompt is rejected', async () => {
    const { prompt: _omitted, ...withoutPrompt } = intent;

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(withoutPrompt);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_PROMPT');
  });

  it('EP-05: an invalid date is rejected', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send({ ...intent, date: '2026-02-30' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_DATE');
  });

  it('EP-06: a group the caller does not belong to is a 404', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send({ ...intent, groupId: '00000000-0000-4000-8000-000000000000' });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('GROUP_NOT_FOUND');
  });

  it('EP-07: the global seven-tool registry is complete while collection exposes only its allowed four', async () => {
    expect([...SEVEN_TOOL_NAMES].sort()).toEqual(
      [
        'compute_cost',
        'get_menu',
        'get_profile',
        'get_travel_time',
        'get_weather',
        'search_places',
        'validate_plan',
      ].sort(),
    );

    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    const names = (modelRequests[0]?.tools ?? [])
      .map((tool) => tool.name)
      .sort();

    expect(names).toEqual([...COLLECTION_TOOL_NAMES].sort());
    expect(names).not.toEqual([...SEVEN_TOOL_NAMES].sort());
    for (const disallowed of COLLECTION_DISALLOWED_TOOL_NAMES) {
      expect(names).not.toContain(disallowed);
    }
  });

  it('EP-08: a provider failure is never a successful plan', async () => {
    script = [
      { kind: 'error', message: 'The Gemini request failed (UNAVAILABLE).' },
    ];

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    expect(response.status).toBe(502);
    expect(response.body.code).toBe('AGENT_RUN_FAILED');
    expect(response.body.draft).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain('Gemini');
  });

  it('EP-09: no provider secret appears in the response', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    const serialized = JSON.stringify(response.body);

    expect(serialized).not.toMatch(/AIza/);
    expect(serialized).not.toContain('GEMINI_API_KEY');
    expect(serialized).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('EP-10: a second member cannot see the first member draft', async () => {
    // Nothing is persisted, so there is no retrieval route for anyone.
    const first = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    const runId = first.body.runId as string;

    const second = await request(app.getHttpServer())
      .get(`/api/v1/planning-runs/${runId}`)
      .set('Authorization', await token());

    expect(second.status).toBe(404);
  });

  it('EP-10b: the run is recorded as the caller own, so its log can be authorized later', async () => {
    const caller = await registerUser(app, 'RunOwner');

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', caller.bearer)
      .send(intent);

    expect(response.status).toBe(201);

    const runId = response.body.runId as string;
    const runs = app.get<InMemoryPlanningRunRepository>(
      PLANNING_RUN_REPOSITORY,
    );

    // The stored fact, not the request: this is what the report log checks.
    expect(await runs.isOwnedBy(runId, caller.userId)).toBe(true);
    expect(await runs.isOwnedBy(runId, 'someone-else')).toBe(false);
  });

  it('EP-11: the returned run id is the id written to the run log', async () => {
    const logPath = join(tmpdir(), `agent-runs-${randomUUID()}.jsonl`);
    const previous = process.env.AGENT_RUN_LOG_PATH;

    process.env.AGENT_RUN_LOG_PATH = logPath;

    // The sink path is read when the module is built, so this needs its own app.
    let logTurn = 0;
    const created = await createAuthTestApp({
      overrides: [
        {
          token: AGENT_MODEL,
          value: {
            id: 'fake-model',
            complete: async (request_) => {
              modelRequests.push(request_);
              const fallback = collectionModelResponses(['me']);
              return fallback[Math.min(logTurn++, 1)];
            },
          } satisfies ModelProvider,
        },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository(
            COLLECTION_PLACE_IDS.map((id) => testPlace(id)),
          ),
        },
      ],
    });

    try {
      // A token is signed by this app's own keys, so the user is registered here.
      const auth = await registerUser(created.app, 'LogUser');

      const response = await request(created.app.getHttpServer())
        .post('/api/v1/planning-runs')
        .set('Idempotency-Key', nextKey())
        .set('Authorization', auth.bearer)
        .send(intent);

      expect(response.status).toBe(201);

      const lines = readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      expect(lines).toHaveLength(1);
      expect(lines[0]?.runId).toBe(response.body.runId);
      // The log says nothing about the prompt or the draft.
      expect(readFileSync(logPath, 'utf8')).not.toContain('museum day');
    } finally {
      await created.close();
      rmSync(logPath, { force: true });

      if (previous === undefined) {
        delete process.env.AGENT_RUN_LOG_PATH;
      } else {
        process.env.AGENT_RUN_LOG_PATH = previous;
      }
    }
  });

  /**
   * The model is adversarial: it tries to name another user, claim the owner
   * role, raise the budgets and move the trip. Every attempt must be inert,
   * because none of those values is read from a tool argument.
   */
  it('EP-12: a model cannot override identity, role, budget, window or start', async () => {
    const caller = await registerUser(app, 'SpoofTarget');
    const group = await groups.create({
      name: 'Spoof group',
      totalBudgetVnd: 1_000_000,
      ownerId: caller.userId,
    });

    // The model calls validate_plan with an argument smuggling trusted fields.
    script = [
      {
        kind: 'tool-calls',
        calls: [
          {
            id: 'call-1',
            name: 'validate_plan',
            arguments: {
              stops: '[]',
              userId: 'someone-else',
              groupId: '00000000-0000-4000-8000-000000000000',
              startingPoint: 'attacker-place',
              hoursFrom: '00:00',
              hoursTo: '23:59',
              groupTotalVnd: 999_999_999,
              memberCapVnd: 999_999_999,
              role: 'owner',
            },
          },
        ],
      },
      ...collectionModelResponses(['me', 'm1']),
    ];

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', caller.bearer)
      .send({
        ...intent,
        groupId: group.id,
        hoursFrom: '10:00',
        hoursTo: '12:00',
      });

    // The run still answers; the smuggled arguments were rejected by the tool
    // schema, which accepts `stops` alone.
    expect(response.status).toBe(201);

    const toolMessage = modelRequests
      .flatMap((entry) => entry.messages)
      .find((message) => message.role === 'tool');

    expect(toolMessage?.content).toMatch(/INVALID_ARGUMENTS/);
    expect(toolMessage?.content).toMatch(/not allowed in the collection stage/);
    // The smuggled identity/role/budget/window/start values never appear in
    // the tool's response, and the run itself still completes normally.
    expect(toolMessage?.content).not.toContain('someone-else');
    expect(toolMessage?.content).not.toContain('999999999');
    expect(response.body.runId).toBeTruthy();
  });

  it('EP-13: a body cannot raise the group budget or the member cap', async () => {
    const caller = await registerUser(app, 'BudgetTarget');
    const group = await groups.create({
      name: 'Budget group',
      totalBudgetVnd: 1_000_000,
      ownerId: caller.userId,
    });

    for (const field of [
      { totalBudgetVnd: 999_999_999 },
      { memberCapVnd: 999_999_999 },
      { spendingCapVnd: 999_999_999 },
      { role: 'owner' },
    ]) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/planning-runs')
        .set('Idempotency-Key', nextKey())
        .set('Authorization', caller.bearer)
        .send({ ...intent, groupId: group.id, ...field });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('UNKNOWN_FIELD');
    }

    // The stored group is untouched.
    const stored = await groups.findById(group.id);

    expect(stored?.totalBudgetVnd).toBe(1_000_000);
  });

  it('EP-14: a non-member cannot run for a group, even by naming its id', async () => {
    const owner = await registerUser(app, 'GroupOwner');
    const stranger = await registerUser(app, 'GroupStranger');
    const group = await groups.create({
      name: 'Private group',
      totalBudgetVnd: 1_000_000,
      ownerId: owner.userId,
    });

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', stranger.bearer)
      .send({ ...intent, groupId: group.id });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('GROUP_NOT_FOUND');
  });

  it('EP-15: a removed member cannot run for the group', async () => {
    const owner = await registerUser(app, 'RemovingOwner');
    const member = await registerUser(app, 'RemovedMember');
    const group = await groups.create({
      name: 'Leaving group',
      totalBudgetVnd: 1_000_000,
      ownerId: owner.userId,
    });

    await groups.joinGroup(group.id, member.userId);
    await groups.setMemberStatus(group.id, member.userId, 'inactive');

    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', member.bearer)
      .send({ ...intent, groupId: group.id });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('GROUP_NOT_FOUND');
  });

  /**
   * The requested window and starting point are server-owned context. In the
   * collection stage `validate_plan` is forbidden before argument parsing, so
   * this HTTP boundary must prove the prohibition; report-window/start-point
   * propagation into the rules is covered at the supported boundaries by
   * EP-17 (prompt context) and the rule/dispatcher tests.
   */
  it('EP-16: requested hours and starting point stay server-owned and validate_plan is forbidden in collection', async () => {
    // This harness boots without a database, so the place data is an
    // in-memory fixture: the production place repository is PostgreSQL.
    // Everything else on the path (context builder, loop, registry, rules)
    // stays the real composition.
    const withPlaces = await createAuthTestApp({
      overrides: [
        {
          token: AGENT_MODEL,
          value: {
            id: 'fake-model',
            complete: async (request_: ModelRequest) => {
              modelRequests.push(request_);

              return (
                script.shift() ?? { kind: 'final', content: validCollection }
              );
            },
          } satisfies ModelProvider,
        },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository([testPlace('p001')]),
        },
      ],
    });

    try {
      // Registered in this app: its keys signed the token.
      const caller = await registerUser(withPlaces.app, 'ContextTarget');
      const group = await withPlaces.groupStore.create({
        name: 'Context group',
        totalBudgetVnd: 5_000_000,
        ownerId: caller.userId,
      });
      await withPlaces.groupStore.setMemberCap(
        group.id,
        caller.userId,
        500_000,
      );

      script = [
        {
          kind: 'tool-calls',
          calls: [
            {
              id: 'call-1',
              name: 'validate_plan',
              // A one-hour stop at 09:00-10:00, before the requested window.
              arguments: {
                stops: JSON.stringify([
                  {
                    date: DATE,
                    place: 'p001',
                    start: '09:00',
                    end: '10:00',
                    items: [{ item: 'p001-item', qty: 1, for: ['me'] }],
                  },
                ]),
              },
            },
          ],
        },
        ...collectionModelResponses(['me']),
      ];

      await request(withPlaces.app.getHttpServer())
        .post('/api/v1/planning-runs')
        .set('Idempotency-Key', nextKey())
        .set('Authorization', caller.bearer)
        .send({
          ...intent,
          groupId: group.id,
          hoursFrom: '12:00',
          hoursTo: '17:00',
          startingPoint: 'start-not-in-matrix',
        });

      const toolMessage = modelRequests
        .flatMap((entry) => entry.messages)
        .find((message) => message.role === 'tool');

      // The collection stage rejects disallowed tools before parsing any
      // arguments, so no smuggled window or starting point can reach them.
      expect(toolMessage?.content).toBe(
        JSON.stringify({
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message:
            'Tool "validate_plan" is not allowed in the collection stage.',
        }),
      );
      // The server-owned request context still reaches the model prompt.
      const prompt = JSON.stringify(modelRequests[0]?.messages ?? []);

      expect(prompt).toContain('12:00');
      expect(prompt).toContain('17:00');
      expect(prompt).toContain('start-not-in-matrix');
    } finally {
      await withPlaces.close();
    }
  });

  it('EP-17: the prompt carries the window and start, and no identity', async () => {
    const caller = await registerUser(app, 'PromptTarget');

    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', caller.bearer)
      .send({ ...intent, hoursFrom: '10:30', hoursTo: '16:45' });

    const serialized = JSON.stringify(modelRequests[0]);

    expect(serialized).toContain('10:30');
    expect(serialized).toContain('16:45');
    expect(serialized).toContain('p001');
    // No email, no user id in what the model sees.
    expect(serialized).not.toContain(caller.userId);
    expect(serialized).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('EP-17b: neither the display name nor the email of the caller reaches the model', async () => {
    const caller = await registerUser(app, 'PromptTarget');

    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', caller.bearer)
      .send(intent);

    const everything = JSON.stringify(modelRequests);

    // registerUser builds the email as `<name>.<n>@example.com`.
    expect(modelRequests.length).toBeGreaterThan(0);
    expect(everything).not.toContain('PromptTarget');
    expect(everything.toLowerCase()).not.toContain('prompttarget');
    expect(everything).not.toContain('example.com');
  });

  it('EP-18: nothing is published by a run', async () => {
    const caller = await registerUser(app, 'NoPublish');
    const group = await groups.create({
      name: 'No publish group',
      totalBudgetVnd: 1_000_000,
      ownerId: caller.userId,
    });

    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', caller.bearer)
      .send({ ...intent, groupId: group.id });

    const publications = await request(app.getHttpServer())
      .get(`/api/v1/groups/${group.id}/publications`)
      .set('Authorization', caller.bearer);

    expect(publications.status).toBe(200);
    expect(publications.body.items).toEqual([]);
  });
});
