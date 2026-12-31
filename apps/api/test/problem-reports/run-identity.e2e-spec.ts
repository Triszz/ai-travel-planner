import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type { ModelProvider } from '../../src/agent/port/model-provider.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { InMemoryProblemReportRepository } from '../../src/problem-reports/in-memory-problem-report.repository.js';
import { PROBLEM_REPORT_REPOSITORY } from '../../src/problem-reports/problem-report.repository.js';
import { InMemoryPlanningRunRepository } from '../../src/planning-runs/in-memory-planning-run.repository.js';
import { PLANNING_RUN_REPOSITORY } from '../../src/planning-runs/planning-run.repository.js';
import { TELEMETRY_STORE } from '../../src/observability/observability.service.js';
import type {
  TelemetryRead,
  TelemetryStore,
} from '../../src/observability/telemetry-store.js';
import type { MetricEvent } from '../../src/observability/metrics.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';

/**
 * T-A8 (B-F9-001): server-bound run identity.
 *
 * The planning-run endpoint already mints `runId` server-side and rejects
 * unknown body fields. The remaining trust boundary is the problem-report
 * association: a report may reference a run only when the server recorded
 * that run as the reporter's own. A fabricated or another member's run id
 * must be refused (404) and must persist nothing.
 */

const DATE = '2026-12-14';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const intent = {
  prompt: 'A museum day',
  date: DATE,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

let keySeq = 0;

/** A distinct deterministic key for each independent logical operation. */
const nextKey = (): string => `e2e-run-identity-${++keySeq}`;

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

function buildPlace(id: string): PlaceWithMenu {
  return {
    id,
    name: `Place ${id}`,
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A test place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 0,
    priceLevel: 1,
    typicalDurationMin: 60,
    openingHours: null,
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [],
  };
}

describe('T-A8 run identity: server-owned runId and report association', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let runs: InMemoryPlanningRunRepository;
  // Set once user A has a recorded run; the fake telemetry stream then
  // carries that run's events, exactly as the agent loop would emit them.
  let ownedRunId = '';

  const telemetry: TelemetryStore = {
    read: async (): Promise<TelemetryRead> => {
      const events: MetricEvent[] =
        ownedRunId === ''
          ? []
          : [
              {
                timestamp: '2026-12-21T00:00:00.000Z',
                eventName: 'run.started',
                runId: ownedRunId,
                attributes: {},
              },
              {
                timestamp: '2026-12-21T00:00:01.000Z',
                eventName: 'tool.call',
                runId: ownedRunId,
                attributes: { tool: 'search_places' },
              },
              {
                timestamp: '2026-12-21T00:00:02.000Z',
                eventName: 'run.completed',
                runId: ownedRunId,
                durationMs: 2_000,
                attributes: {},
              },
            ];

      return {
        events,
        parseErrors: [],
        linesKept: events.length,
        modifiedAt: '2026-12-21T00:00:02.000Z',
        error: null,
      };
    },
  };

  beforeAll(async () => {
    runs = new InMemoryPlanningRunRepository();
    const fakeModel: ModelProvider = {
      id: 'fake-model',
      complete: async () => ({ kind: 'final', content: validDraft }),
    };

    const created = await createAuthTestApp({
      overrides: [
        { token: AGENT_MODEL, value: fakeModel },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository([buildPlace('p001')]),
        },
        {
          token: PROBLEM_REPORT_REPOSITORY,
          value: new InMemoryProblemReportRepository(
            new Map([['p001', { name: 'Place p001' }]]),
          ),
        },
        { token: PLANNING_RUN_REPOSITORY, value: runs },
        { token: TELEMETRY_STORE, value: telemetry },
      ],
    });

    app = created.app;
    close = created.close;
  });

  afterAll(async () => {
    await close();
  });

  const http = () => request(app.getHttpServer());

  const startRun = (bearer: string, extra: Record<string, unknown> = {}) =>
    http()
      .post('/api/v1/planning-runs')
      .set('Authorization', bearer)
      .set('Idempotency-Key', nextKey())
      .send({ ...intent, ...extra });

  const submitReport = (bearer: string, body: Record<string, unknown>) =>
    http()
      .post('/api/v1/problem-reports')
      .set('Authorization', bearer)
      .send({ placeId: 'p001', category: 'closed', detail: 'x', ...body });

  const listReports = (bearer: string) =>
    http().get('/api/v1/problem-reports').set('Authorization', bearer);

  it('RID-01: a client-supplied runId is refused and creates no run record', async () => {
    const caller = await registerUser(app, 'RunFabricator');

    const response = await startRun(caller.bearer, {
      runId: 'fabricated-run-1',
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
    expect(await runs.isOwnedBy('fabricated-run-1', caller.userId)).toBe(false);
  });

  it('RID-02: the returned runId is server-generated and owned by the caller', async () => {
    const caller = await registerUser(app, 'RunOwnerA');

    const response = await startRun(caller.bearer);

    expect(response.status).toBe(201);
    expect(response.body.runId).toMatch(UUID_RE);
    expect(response.body.runId).not.toBe('fabricated-run-1');
    expect(await runs.isOwnedBy(response.body.runId, caller.userId)).toBe(true);
    expect(await runs.isOwnedBy(response.body.runId, 'someone-else')).toBe(
      false,
    );

    ownedRunId = response.body.runId as string;
  });

  it('RID-03: repeated identical requests are two independent runs', async () => {
    const caller = await registerUser(app, 'RunRepeat');

    const first = await startRun(caller.bearer);
    const second = await startRun(caller.bearer);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.runId).toMatch(UUID_RE);
    expect(second.body.runId).toMatch(UUID_RE);
    expect(second.body.runId).not.toBe(first.body.runId);
    expect(await runs.isOwnedBy(first.body.runId, caller.userId)).toBe(true);
    expect(await runs.isOwnedBy(second.body.runId, caller.userId)).toBe(true);
  });

  it('RID-04: a fabricated runId cannot be attached to a problem report', async () => {
    const caller = await registerUser(app, 'ReportFabricator');

    const response = await submitReport(caller.bearer, {
      runId: 'fabricated-run-1',
    });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('RUN_NOT_FOUND');
    expect((await listReports(caller.bearer)).body.total).toBe(0);
  });

  it('RID-05: cross-user collision — B cannot reference A run, and A data is untouched', async () => {
    const owner = await registerUser(app, 'RunVictim');
    const attacker = await registerUser(app, 'RunAttacker');

    const run = await startRun(owner.bearer);
    const runId = run.body.runId as string;

    const response = await submitReport(attacker.bearer, { runId });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('RUN_NOT_FOUND');
    expect((await listReports(attacker.bearer)).body.total).toBe(0);
    // The owner's run record is unchanged and still only theirs.
    expect(await runs.isOwnedBy(runId, owner.userId)).toBe(true);
    expect(await runs.isOwnedBy(runId, attacker.userId)).toBe(false);
    expect((await listReports(owner.bearer)).body.total).toBe(0);
  });

  it('RID-06: the owner can report against their own run and read its log', async () => {
    const caller = await registerUser(app, 'RunReporter');

    const run = await startRun(caller.bearer);
    const runId = run.body.runId as string;
    ownedRunId = runId;

    const created = await submitReport(caller.bearer, { runId });

    expect(created.status).toBe(201);
    expect(created.body.runId).toBe(runId);

    const log = await http()
      .get(`/api/v1/problem-reports/${created.body.id}/run-log`)
      .set('Authorization', caller.bearer);

    expect(log.status).toBe(200);
    expect(log.body.runId).toBe(runId);
    expect(log.body.total).toBe(3);
    expect(log.body.terminalOutcome).toBe('run.completed');
  });

  it('RID-07: an unknown place is still refused before any association is stored', async () => {
    const caller = await registerUser(app, 'RunPlaceCheck');

    const run = await startRun(caller.bearer);

    const response = await submitReport(caller.bearer, {
      placeId: 'no-such-place',
      runId: run.body.runId as string,
    });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PLACE_NOT_FOUND');
    expect((await listReports(caller.bearer)).body.total).toBe(0);
  });

  it('RID-08: forged identity fields are refused on both boundaries', async () => {
    const caller = await registerUser(app, 'RunForger');

    const runAttempt = await startRun(caller.bearer, {
      userId: 'someone-else',
    });
    expect(runAttempt.status).toBe(400);
    expect(runAttempt.body.code).toBe('UNKNOWN_FIELD');

    const reportAttempt = await submitReport(caller.bearer, {
      reporterId: 'someone-else',
    });
    expect(reportAttempt.status).toBe(400);
    expect(reportAttempt.body.code).toBe('UNKNOWN_FIELD');
    expect((await listReports(caller.bearer)).body.total).toBe(0);
  });
});
