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
import { SEVEN_TOOL_NAMES } from '../../src/agent/tools/registry.js';
import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';
import { InMemoryPlanningRunRepository } from '../../src/planning-runs/in-memory-planning-run.repository.js';
import { PLANNING_RUN_REPOSITORY } from '../../src/planning-runs/planning-run.repository.js';
import { testPlace } from '../support/rule-sources.js';

const DATE = '2026-12-14';

let keySeq = 0;

/** A distinct deterministic key for each independent logical operation. */
const nextKey = (): string => `e2e-planning-${++keySeq}`;

const validDraft = JSON.stringify({
  days: [
    {
      date: DATE,
      stops: [
        {
          placeId: 'p001',
          startAt: `${DATE}T09:00:00+07:00`,
          endAt: `${DATE}T10:00:00+07:00`,
          selectedItems: [
            { itemId: 'p001-m1', quantity: 1, memberIds: ['u1'] },
          ],
        },
      ],
    },
  ],
});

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

  beforeAll(async () => {
    script = [];
    modelRequests = [];

    const fake: ModelProvider = {
      id: 'fake-model',
      complete: async (request_) => {
        modelRequests.push(request_);

        return script.shift() ?? { kind: 'final', content: validDraft };
      },
    };

    const created = await createAuthTestApp({
      overrides: [{ token: AGENT_MODEL, value: fake }],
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

  it('EP-02: a valid request returns a private draft, never a false completion', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    expect(response.status).toBe(201);
    expect(response.body.draft).toBeTruthy();
    // The draft validator runs the real rules; the reference data has no
    // opening hours for this fixture place, so the run reports its warnings
    // instead of claiming completion.
    expect(response.body.status).not.toBe('completed');
    expect(response.body.validated).toBe(false);
    expect(response.body.warnings.length).toBeGreaterThan(0);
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

  it('EP-07: the seven-tool registry is complete and the model sees exactly them', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Idempotency-Key', nextKey())
      .set('Authorization', await token())
      .send(intent);

    const names = (modelRequests[0]?.tools ?? [])
      .map((tool) => tool.name)
      .sort();

    expect(names).toEqual([...SEVEN_TOOL_NAMES].sort());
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
    const created = await createAuthTestApp({
      overrides: [
        {
          token: AGENT_MODEL,
          value: {
            id: 'fake-model',
            complete: async () => ({ kind: 'final', content: validDraft }),
          } satisfies ModelProvider,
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
      { kind: 'final', content: validDraft },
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
    expect(toolMessage?.content).toMatch(/Unknown argument/);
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
   * The trusted values really reach the rules.
   *
   * The model calls validate_plan for one stop, and the answer is checked for
   * the violation only the real context can produce: the requested window
   * (V2/OUTSIDE_REQUEST) and the starting point's first leg (V3/TRAVEL_TIME).
   */
  it('EP-16: the requested hours and starting point reach validate_plan', async () => {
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

              return script.shift() ?? { kind: 'final', content: validDraft };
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
        { kind: 'final', content: validDraft },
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

      // V2: the stop is outside the request's own window, and it names it.
      expect(toolMessage?.content).toContain('OUTSIDE_REQUEST');
      expect(toolMessage?.content).toContain('12:00-17:00');
      // V3: there is exactly one stop, so the only leg that can be checked is
      // the first one, from the starting point. It is reported as unknown,
      // which only happens when a starting point reached the rules: with no
      // starting point the first leg is skipped and no TRAVEL_TIME appears.
      expect(toolMessage?.content).toContain('TRAVEL_TIME');
      expect(toolMessage?.content).toContain('"stop":1');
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
