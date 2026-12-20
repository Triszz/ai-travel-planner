import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  OPERATOR_DIRECTORY,
  type OperatorDirectory,
} from '../../src/observability/operator-access.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';

/**
 * GET /observability/*: who may read telemetry, and what it exposes.
 *
 * The real authentication guard, the real token verifier and the real signing
 * keys are used. Only two things are controlled by the test: the telemetry
 * file (a fixture in a temporary directory) and the operator set (an in-memory
 * directory, because the production one is read from the environment once at
 * startup and is covered by `operator-access.spec.ts`).
 */

const RUN_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_RUN_ID = '99999999-8888-7777-6666-555555555555';

const NOW = Date.now();
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

function eventLine(entry: Record<string, unknown>): string {
  return `${JSON.stringify(entry)}\n`;
}

const EVENT_LINES = [
  eventLine({
    timestamp: at(-120_000),
    level: 'info',
    service: 'api',
    eventName: 'run.started',
    mode: 'agent',
    runId: RUN_ID,
    requestId: RUN_ID,
    attributes: {},
  }),
  eventLine({
    timestamp: at(-110_000),
    level: 'debug',
    service: 'api',
    eventName: 'model.call.started',
    mode: 'agent',
    runId: RUN_ID,
    attributes: { model: 'gemini:test-model' },
  }),
  eventLine({
    timestamp: at(-100_000),
    level: 'debug',
    service: 'api',
    eventName: 'model.call.succeeded',
    mode: 'agent',
    runId: RUN_ID,
    durationMs: 1000,
    status: 'success',
    attributes: {
      model: 'gemini:test-model',
      promptTokens: 10,
      totalTokens: 12,
    },
  }),
  eventLine({
    timestamp: at(-90_000),
    level: 'debug',
    service: 'api',
    eventName: 'tool.call.started',
    mode: 'agent',
    runId: RUN_ID,
    attributes: { tool: 'search_places' },
  }),
  eventLine({
    timestamp: at(-80_000),
    level: 'debug',
    service: 'api',
    eventName: 'tool.call.succeeded',
    mode: 'agent',
    runId: RUN_ID,
    durationMs: 500,
    status: 'success',
    attributes: {
      tool: 'search_places',
      argumentStructure: 'valid',
      outputStructure: 'valid',
    },
  }),
  eventLine({
    timestamp: at(-60_000),
    level: 'info',
    service: 'api',
    eventName: 'run.completed',
    mode: 'agent',
    runId: RUN_ID,
    durationMs: 60_000,
    status: 'success',
    attributes: {},
  }),
  eventLine({
    timestamp: at(-60_000),
    level: 'info',
    service: 'api',
    eventName: 'run.started',
    mode: 'agent',
    runId: OTHER_RUN_ID,
    attributes: {},
  }),
  '{ this line is not json',
];

describe('observability endpoints', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let directory: string;
  const operators = new Set<string>();
  const operatorDirectory: OperatorDirectory = {
    isOperator: (userId) => operators.has(userId),
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'atp-observability-'));
    const telemetryPath = join(directory, 'agent-telemetry.jsonl');

    writeFileSync(telemetryPath, EVENT_LINES.join(''), 'utf8');
    process.env.AGENT_TELEMETRY_PATH = telemetryPath;
    process.env.AGENT_ALERT_HISTORY_PATH = join(
      directory,
      'agent-alerts.jsonl',
    );

    const created = await createAuthTestApp({
      overrides: [{ token: OPERATOR_DIRECTORY, value: operatorDirectory }],
    });

    app = created.app;
    close = created.close;
  });

  afterAll(async () => {
    await close();
    rmSync(directory, { recursive: true, force: true });
    delete process.env.AGENT_TELEMETRY_PATH;
    delete process.env.AGENT_ALERT_HISTORY_PATH;
  });

  const http = () => request(app.getHttpServer());

  /** A user who is in the operator set, and one who is not. */
  async function scene(): Promise<{
    operator: string;
    plain: string;
    operatorId: string;
  }> {
    const operator = await registerUser(app, 'Operator');

    operators.add(operator.userId);

    const plain = await registerUser(app, 'PlainUser');

    return {
      operator: operator.bearer,
      plain: plain.bearer,
      operatorId: operator.userId,
    };
  }

  it('OB-01: an unauthenticated request is rejected', async () => {
    const response = await http().get('/api/v1/observability/metrics');

    expect(response.status).toBe(401);
  });

  it('OB-10: the health route is protected too, and reports the pipeline', async () => {
    const anonymous = await http().get('/api/v1/observability/health');

    expect(anonymous.status).toBe(401);

    const { operator, plain } = await scene();
    const forbidden = await http()
      .get('/api/v1/observability/health')
      .set('Authorization', plain);

    expect(forbidden.status).toBe(403);

    const response = await http()
      .get('/api/v1/observability/health')
      .set('Authorization', operator);

    expect(response.status).toBe(200);
    // The file backend of this harness, reported as what it is.
    expect(response.body.storage.backend).toBe('file');
    expect(response.body.storage.telemetry.available).toBe(true);
    // The scheduler is external: its next run is never invented.
    expect(response.body.scheduler.nextRunKnown).toBe(false);
    // No path, host or credential in the operational view.
    expect(JSON.stringify(response.body)).not.toContain('.jsonl');
    expect(JSON.stringify(response.body)).not.toContain('postgresql://');
  });

  it('OB-02: a signed-in non-operator is forbidden by the backend', async () => {
    const { plain } = await scene();
    const response = await http()
      .get('/api/v1/observability/metrics')
      .set('Authorization', plain);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('FORBIDDEN');
  });

  it('OB-03: a configured operator reads the metrics', async () => {
    const { operator } = await scene();
    const response = await http()
      .get('/api/v1/observability/metrics')
      .set('Authorization', operator);

    expect(response.status).toBe(200);
    // The aggregator's own output, over the real fixture events.
    expect(response.body.metrics.runCount).toBe(2);
    expect(response.body.metrics.planDurationMs.p50).toBe(60_000);
    expect(response.body.metrics.toolStructure.valid).toBe(1);
    expect(response.body.timezone).toBe('UTC');
    expect(response.body.source.available).toBe(true);
    // A malformed line is reported as a data-quality issue, not a crash.
    expect(response.body.source.parseErrors).toEqual([
      { line: 8, reason: 'NOT_JSON' },
    ]);
    // Unavailable is not zero.
    expect(response.body.metrics.modelSpend.available).toBe(false);
  });

  it('OB-04: the run lookup returns only that run', async () => {
    const { operator } = await scene();
    const response = await http()
      .get(`/api/v1/observability/runs/${RUN_ID}`)
      .set('Authorization', operator);

    expect(response.status).toBe(200);
    expect(response.body.runId).toBe(RUN_ID);
    expect(
      response.body.events.every(
        (event: { runId?: string }) => event.runId === RUN_ID,
      ),
    ).toBe(true);
    expect(response.body.events).toHaveLength(6);
    expect(response.body.trace.terminalOutcome).toBe('run.completed');
    expect(response.body.trace.durationMs).toBe(60_000);
    // The started spans are not paired with their completion.
    expect(response.body.trace.limitations.length).toBeGreaterThan(0);
    expect(
      response.body.trace.steps.some(
        (step: { unmatchedStart: boolean }) => step.unmatchedStart === false,
      ),
    ).toBe(true);
  });

  it('OB-05: a malformed run id is rejected', async () => {
    const { operator } = await scene();
    const response = await http()
      .get('/api/v1/observability/runs/not%20a%20run')
      .set('Authorization', operator);

    expect(response.status).toBe(400);
  });

  it('OB-06: an over-long range is rejected', async () => {
    const { operator } = await scene();
    const response = await http()
      .get(
        `/api/v1/observability/metrics?from=${encodeURIComponent(at(-8 * 24 * 60 * 60 * 1000))}`,
      )
      .set('Authorization', operator);

    expect(response.status).toBe(400);
  });

  it('OB-07: the alert history is readable and empty until an evaluation runs', async () => {
    const { operator } = await scene();
    const response = await http()
      .get('/api/v1/observability/alerts')
      .set('Authorization', operator);

    expect(response.status).toBe(200);
    expect(response.body.entries).toEqual([]);
    expect(response.body.rule.id).toBe('ALERT-SLO-PLAN-LATENCY');
    expect(response.body.current.open).toBeNull();
  });

  it('OB-08: no observability route mutates anything', async () => {
    const { operator } = await scene();

    for (const method of ['post', 'patch', 'delete'] as const) {
      const response = await http()
        [method]('/api/v1/observability/metrics')
        .set('Authorization', operator);

      expect(response.status).toBe(404);
    }
  });

  it('OB-09: the response carries no token, email, member name or user id', async () => {
    const { operator, operatorId } = await scene();
    const response = await http()
      .get('/api/v1/observability/metrics')
      .set('Authorization', operator);
    const serialized = JSON.stringify(response.body);

    expect(serialized).not.toContain('@example.com');
    expect(serialized).not.toContain('Operator');
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain(operatorId);
    expect(serialized).not.toContain('eyJ');
  });
});
