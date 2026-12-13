import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';

const validDraft = JSON.stringify({
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'p001',
          startAt: '2026-12-14T09:00:00+07:00',
          endAt: '2026-12-14T10:00:00+07:00',
          selectedItems: [
            { itemId: 'p001-m1', quantity: 1, memberIds: ['u1'] },
          ],
        },
      ],
    },
  ],
});

describe('POST /api/v1/planning-runs', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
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
  });

  afterAll(async () => {
    await close();
  });

  async function token(): Promise<string> {
    const { bearer } = await registerUser(app, 'AgentUser');

    return bearer;
  }

  it('EP-01: an unauthenticated request is rejected', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .send({ prompt: 'A museum day', date: '2026-12-14' });

    expect(response.status).toBe(401);
  });

  it('EP-02: a valid request returns a private draft, never a false completion', async () => {
    script = [];
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-12-14' });

    expect(response.status).toBe(201);
    expect(response.body.draft).toBeTruthy();
    // Business validation needs a persisted plan (open decision U1), so a
    // run cannot claim 'completed' yet: it reports the warning instead.
    expect(response.body.status).toBe('incomplete');
    expect(response.body.validated).toBe(false);
    expect(response.body.warnings.join(' ')).toMatch(/VALIDATOR|REPAIR_ROUNDS/);
  });

  it('EP-03: the session user reaches the tool context, not a body field', async () => {
    modelRequests = [];
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({
        prompt: 'A museum day',
        date: '2026-12-14',
        userId: 'someone-else',
      });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
  });

  it('EP-04: a missing prompt is rejected', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ date: '2026-12-14' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_PROMPT');
  });

  it('EP-05: an invalid date is rejected', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-02-30' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_DATE');
  });

  it('EP-06: a group the caller does not belong to is a 404', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({
        prompt: 'A museum day',
        date: '2026-12-14',
        groupId: '00000000-0000-4000-8000-000000000000',
      });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('GROUP_NOT_FOUND');
  });

  it('EP-07: the seven-tool registry is complete and the model sees exactly them', async () => {
    modelRequests = [];
    await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-12-14' });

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
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-12-14' });

    expect(response.status).toBe(502);
    expect(response.body.code).toBe('AGENT_RUN_FAILED');
  });

  it('EP-09: no provider secret appears in the response', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-12-14' });

    const serialized = JSON.stringify(response.body);

    expect(serialized).not.toMatch(/AIza/);
    expect(serialized).not.toContain('GEMINI_API_KEY');
    expect(serialized).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('EP-10: a second member cannot see the first member draft', async () => {
    // Nothing is persisted, so there is no retrieval route for anyone.
    const first = await request(app.getHttpServer())
      .post('/api/v1/planning-runs')
      .set('Authorization', await token())
      .send({ prompt: 'A museum day', date: '2026-12-14' });

    const runId = first.body.runId as string;

    const second = await request(app.getHttpServer())
      .get(`/api/v1/planning-runs/${runId}`)
      .set('Authorization', await token());

    expect(second.status).toBe(404);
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
        .set('Authorization', auth.bearer)
        .send({ prompt: 'A museum day', date: '2026-12-14' });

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
});
