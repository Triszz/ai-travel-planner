import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  idempotencyScope,
  sameJson,
} from '../../candidate-workflow/repositories/prisma/prisma-mappers.js';

import { jsonSafeDraft, PlanningRunService } from './planning-run.service.js';
import type { PlanningRunInput } from './planning-run.request.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryIdempotencyRepository,
} from '../../candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import { buildAgentLoop } from './agent.composition.js';
import type { ModelProvider } from '../port/model-provider.js';
import type { TelemetryEvent } from '../../observability/event.js';
import type { AgentReferenceData } from './reference-data.js';
import type { MemberProfileRepository } from '../../profile/member-profile.repository.js';
import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import { LEDGER_LEASE } from '../../candidate-workflow/persistence.types.js';
import { createSpendLedger } from '../../observability/spend-cap.js';
import {
  buildTestOpeningHours,
  InMemoryPlaceRepository,
} from '../../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';

const baseInput: PlanningRunInput = {
  prompt: 'Collect places',
  date: '2026-12-14',
  groupId: null,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
  amountVnd: 200_000,
};

const trusted = {
  userId: 'user-1',
  groupId: null,
  aliasByUser: new Map([['user-1', 'me']]),
  userByAlias: new Map([['me', 'user-1']]),
  activeAliases: ['me'],
} as unknown as {
  readonly userId: string;
  readonly groupId: string | null;
  readonly aliasByUser: Map<string, string>;
  readonly userByAlias: Map<string, string>;
  readonly activeAliases: string[];
};

const endpoint = 'POST /api/v1/planning-runs';
const key = 'f4-remediation-key';
const scope = idempotencyScope(trusted.userId, endpoint, key);

function fingerprint(input: PlanningRunInput) {
  return {
    prompt: input.prompt,
    date: input.date,
    groupId: input.groupId,
    hoursFrom: input.hoursFrom,
    hoursTo: input.hoursTo,
    startingPoint: input.startingPoint,
    amountVnd: input.amountVnd,
  };
}

function claimInput(
  fp: unknown,
  workerId = 'worker-1',
  runId: string | null = null,
) {
  const now = Date.now();
  return {
    ownerId: trusted.userId,
    endpoint,
    idempotencyKey: key,
    runId,
    fingerprint: fp,
    workerId,
    leaseExpiresAt: new Date(now + LEDGER_LEASE.LEASE_MS),
    expiresAt: new Date(now + 24 * 60 * 60 * 1000),
  };
}

describe('T-PB-F4-REMEDIATION-19 fingerprint semantic equality (DQ-06)', () => {
  const canonical = fingerprint(baseInput);

  it('same seven fields with different key order compare equal', () => {
    const reordered = {
      amountVnd: canonical.amountVnd,
      startingPoint: canonical.startingPoint,
      hoursTo: canonical.hoursTo,
      hoursFrom: canonical.hoursFrom,
      groupId: canonical.groupId,
      date: canonical.date,
      prompt: canonical.prompt,
    };
    expect(sameJson(canonical, reordered)).toBe(true);
    expect(canonicalJson(canonical)).toBe(canonicalJson(reordered));
  });

  it('a different field value is a genuine conflict', () => {
    expect(sameJson(canonical, { ...canonical, amountVnd: 200_001 })).toBe(
      false,
    );
    expect(sameJson(canonical, { ...canonical, prompt: 'Other' })).toBe(false);
  });

  it('missing key and explicit null are distinct', () => {
    const withoutGroupId = { ...canonical };
    delete (withoutGroupId as Record<string, unknown>).groupId;
    expect(sameJson(canonical, { ...canonical, groupId: null })).toBe(true);
    expect(sameJson(withoutGroupId, { ...canonical, groupId: null })).toBe(
      false,
    );
  });

  it('default-like values and omitted values are not silently equivalent', () => {
    const withoutStartingPoint = { ...canonical };
    delete (withoutStartingPoint as Record<string, unknown>).startingPoint;
    expect(
      sameJson(withoutStartingPoint, { ...canonical, startingPoint: '' }),
    ).toBe(false);
    expect(sameJson(canonical, { ...canonical, amountVnd: 0 })).toBe(false);
  });

  it('numeric value and numeric string are distinct', () => {
    expect(sameJson(canonical, { ...canonical, amountVnd: '200000' })).toBe(
      false,
    );
  });

  it('empty string and null are distinct', () => {
    expect(sameJson(canonical, { ...canonical, startingPoint: '' })).toBe(
      false,
    );
    expect(sameJson(canonical, { ...canonical, startingPoint: null })).toBe(
      false,
    );
    expect(
      sameJson(
        { ...canonical, startingPoint: '' },
        { ...canonical, startingPoint: null },
      ),
    ).toBe(false);
  });

  it('JSONB-style key reordering on a persisted fingerprint replays without conflict', async () => {
    const store = createCandidateWorkflowMemoryStore();
    const idempotency = new InMemoryIdempotencyRepository(store);
    await idempotency.claim(claimInput(canonical));
    const persisted = (await idempotency.findByScope(scope))!;
    // Emulate PostgreSQL jsonb: same semantic object, different key order.
    const jsonbRead = JSON.parse(
      JSON.stringify(persisted.fingerprint, Object.keys(canonical).reverse()),
    );
    expect(Object.keys(jsonbRead)).not.toEqual(Object.keys(canonical));
    await expect(
      idempotency.claim(claimInput(jsonbRead, 'worker-2')),
    ).resolves.toMatchObject({
      scope,
      status: 'in-progress',
    });
    await expect(
      idempotency.claim(
        claimInput({ ...jsonbRead, amountVnd: 123 }, 'worker-2'),
      ),
    ).rejects.toThrow(/fingerprint/i);
  });

  it('backward-compatible legacy persisted fingerprint rows remain comparable', async () => {
    const store = createCandidateWorkflowMemoryStore();
    const idempotency = new InMemoryIdempotencyRepository(store);
    await idempotency.claim(claimInput(canonical));
    const legacy = (await idempotency.findByScope(scope))!;
    // A pre-remediation row keeps the same 7 fields; only key order can vary.
    expect(sameJson(legacy.fingerprint, canonical)).toBe(true);
    expect(
      sameJson(legacy.fingerprint, { ...canonical, date: '2026-12-15' }),
    ).toBe(false);
  });
});

describe('T-PB-F4-REMEDIATION-19 provenance public contract (DQ-07)', () => {
  it('converts internal Map provenance and eligibilityByPlace to plain JSON objects', () => {
    const provenance = new Map<string, unknown>([
      ['p002', { hash: 'h2', references: [{ tool: 'get_menu' }] }],
      ['p001', { hash: 'h1', references: [{ tool: 'search_places' }] }],
    ]);
    const eligibilityByPlace = new Map<string, boolean>([
      ['p001', true],
      ['p002', false],
    ]);
    const converted = jsonSafeDraft({
      candidates: [{ placeId: 'p001' }, { placeId: 'p002' }],
      provenance,
      eligibilityByPlace,
    });

    expect(converted.provenance).not.toBeInstanceOf(Map);
    expect(converted.eligibilityByPlace).not.toBeInstanceOf(Map);
    expect(converted.provenance).toEqual({
      p002: { hash: 'h2', references: [{ tool: 'get_menu' }] },
      p001: { hash: 'h1', references: [{ tool: 'search_places' }] },
    });
    expect(converted.eligibilityByPlace).toEqual({ p001: true, p002: false });
    // Every place remains associated with its own provenance.
    for (const [placeId, value] of provenance.entries()) {
      expect(
        (converted.provenance as Record<string, unknown>)[placeId],
      ).toEqual(value);
    }
    const serialized = JSON.parse(JSON.stringify(converted));
    expect(serialized.provenance).toEqual(converted.provenance);
    expect(serialized.eligibilityByPlace).toEqual(converted.eligibilityByPlace);
  });

  it('empty provenance maps become plain empty objects', () => {
    const converted = jsonSafeDraft({
      provenance: new Map(),
      eligibilityByPlace: new Map(),
    });
    expect(converted).toEqual({ provenance: {}, eligibilityByPlace: {} });
    expect(JSON.parse(JSON.stringify(converted))).toEqual(converted);
  });

  it('replay returns the same plain-object provenance as the original response', async () => {
    const store = createCandidateWorkflowMemoryStore();
    const idempotency = new InMemoryIdempotencyRepository(store);
    await idempotency.claim(
      claimInput(fingerprint(baseInput), 'worker-1', 'run-1'),
    );
    const original = jsonSafeDraft({
      candidates: [],
      provenance: new Map([['p001', { hash: 'h1' }]]),
      eligibilityByPlace: new Map([['p001', true]]),
    });
    const view = {
      runId: 'run-1',
      status: 'completed' as const,
      draft: original,
      warnings: [],
      limitReached: null,
      toolCalls: 1,
      repairRounds: 0,
      validated: true,
    };
    await idempotency.complete({
      scope,
      workerId: 'worker-1',
      responseStatus: 200,
      responseBody: view,
      resultRef: 'run-1',
    });
    const replay = (await idempotency.findByScope(scope))!;
    expect(replay.responseBody).toEqual(view);
    expect((replay.responseBody as typeof view).draft?.provenance).toEqual({
      p001: { hash: 'h1' },
    });
    expect(JSON.parse(JSON.stringify(replay.responseBody))).toEqual(view);
  });
});

describe('T-PB-F4-REMEDIATION-19 B3a atomics, reclaim and durable fencing', () => {
  function harness(
    options: {
      transactional?: boolean;
      failBind?: boolean;
      failRunRecord?: boolean;
      workerSequence?: readonly string[];
    } = {},
  ) {
    const store = createCandidateWorkflowMemoryStore();
    const budget = new InMemoryBudgetPersistenceRepository(store);
    const idempotency = new InMemoryIdempotencyRepository(store);
    const runs = new InMemoryPlanningRunRepository();
    const events: TelemetryEvent[] = [];
    const telemetry = createTelemetryRecorder({ sink: (e) => events.push(e) });
    let toolCallCount = 0;
    const model: ModelProvider = {
      id: 'fixture-f4',
      complete: async () => {
        toolCallCount += 1;
        // Tool evidence comes first so the collection validator accepts the
        // final draft; the B3a/reclaim tests below observe a completed run.
        if (toolCallCount === 1) {
          return {
            kind: 'tool-calls',
            calls: [{ id: 'call-1', name: 'search_places', arguments: {} }],
          };
        }
        return {
          kind: 'final',
          content: JSON.stringify({
            candidates: Array.from({ length: 12 }, (_, index) => ({
              placeId: `p00${index + 1}`,
              scores: { me: 8 },
              reasoning: { me: 'collected' },
            })),
          }),
        };
      },
    };
    const originalBind = idempotency.bindRunId.bind(idempotency);
    if (options.failBind) {
      idempotency.bindRunId = async (s, r, w, client) => {
        if (client !== undefined) return false;
        return originalBind(s, r, w);
      };
    }
    const originalRecord = runs.record.bind(runs);
    if (options.failRunRecord) {
      runs.record = async (run, client) => {
        if (client !== undefined) throw new Error('PlanningRun insert failed');
        return originalRecord(run);
      };
    }
    let workerIndex = 0;
    const workerIds = options.workerSequence ?? ['worker-A', 'worker-B'];
    const service = new PlanningRunService({
      groups: new InMemoryGroupStore(),
      loopFor: (_groupId, identity, execution) =>
        Promise.resolve(
          buildAgentLoop(
            {
              places: new InMemoryPlaceRepository(
                Array.from({ length: 12 }, (_, index): PlaceWithMenu => {
                  const placeId = `p00${index + 1}`;
                  return {
                    id: placeId,
                    name: `Place ${placeId}`,
                    nameEn: null,
                    category: 'museum',
                    categoryVi: 'B?o t?ng',
                    district: 'Qu?n 3',
                    address: '28 Vo Van Tan',
                    lat: 10.7795,
                    lon: 106.692,
                    coordPrecision: 'poi',
                    description: 'Fixture place',
                    indoorOutdoor: 'indoor',
                    ticketPriceVnd: 60_000,
                    priceLevel: 2,
                    typicalDurationMin: 120,
                    openingHours: buildTestOpeningHours({
                      mon: [{ startMinute: 540, endMinute: 1020 }],
                    }),
                    openingHoursNote: null,
                    interests: ['history'],
                    sources: [],
                    menuItems: [
                      {
                        itemId: `${placeId}-ticket`,
                        placeId,
                        name: 'Ticket',
                        kind: 'ticket',
                        priceVnd: 60_000,
                      },
                    ],
                  };
                }),
              ),
              groups: new InMemoryGroupStore(),
              validator: {} as PlanValidator,
              model,
              referenceData: async (): Promise<AgentReferenceData> => ({
                travelMatrix: null,
                weather: null,
              }),
              now: () => Date.now(),
              profiles: {
                findInterests: async () => [],
              } as unknown as MemberProfileRepository,
              checkIns: {
                list: async () => [],
              } as unknown as CheckInRepository,
            },
            null,
            {
              ...(identity === undefined ? {} : { runLogIdentity: identity }),
              onRunLogged: () => {},
              telemetry,
              production: {
                budgetRepository: budget,
                nextWorkerId: () =>
                  workerIds[workerIndex++] ?? `worker-${workerIndex}`,
                execution,
              },
            },
          ),
        ).then((loop) => {
          (loop as unknown as { spendLedger: unknown }).spendLedger =
            createSpendLedger({
              capMicros: 0,
              currency: 'USD',
              whenCostUnknown: 'allow',
              source: 'f4-remediation-test',
            });
          return loop;
        }),
      runs,
      referenceData: async () => ({ travelMatrix: null, weather: null }),
      budgetRepository: budget,
      idempotency,
      nextWorkerId: () => workerIds[workerIndex++] ?? `worker-${workerIndex}`,
      telemetry,
      runTransaction:
        options.transactional === false
          ? undefined
          : async (work) => {
              const scoped = {
                ...store,
                idempotency: new Map(),
              };
              const transactionalIdempotency =
                new InMemoryIdempotencyRepository(scoped);
              const transactionalRuns = new InMemoryPlanningRunRepository();
              const boundOperations: Array<() => void> = [];
              const install = (
                target: Record<string, unknown>,
                name: string,
                fn: (...args: never[]) => unknown,
              ) => {
                const original = target[name] as (...args: never[]) => unknown;
                boundOperations.push(() => {
                  target[name] = original;
                });
                target[name] = fn;
              };
              const originalClaim = idempotency.claim.bind(idempotency);
              const originalLock = idempotency.lockByScope.bind(idempotency);
              const originalBind = idempotency.bindRunId.bind(idempotency);
              const originalReclaim =
                idempotency.reclaimExpiredLease.bind(idempotency);
              const originalRecord = runs.record.bind(runs);
              install(
                idempotency as unknown as Record<string, unknown>,
                'claim',
                (input, client) =>
                  client === undefined
                    ? originalClaim(input as never)
                    : transactionalIdempotency.claim(input as never),
              );
              install(
                idempotency as unknown as Record<string, unknown>,
                'lockByScope',
                (client, s) =>
                  client === undefined
                    ? originalLock(client, s as never)
                    : transactionalIdempotency.lockByScope(client, s as never),
              );
              const transactionalBind = async (
                s: unknown,
                r: unknown,
                w: unknown,
              ) => {
                if (options.failBind) return false;
                return transactionalIdempotency.bindRunId(
                  s as never,
                  r as never,
                  w as never,
                );
              };
              const installedBind = (
                s: unknown,
                r: unknown,
                w: unknown,
                client: unknown,
              ) =>
                client === undefined
                  ? originalBind(s as never, r as never, w as never)
                  : transactionalBind(s as never, r as never, w as never);
              install(
                idempotency as unknown as Record<string, unknown>,
                'bindRunId',
                installedBind,
              );
              install(
                idempotency as unknown as Record<string, unknown>,
                'reclaimExpiredLease',
                (s, d, w, client) =>
                  client === undefined
                    ? originalReclaim(s as never, d as never, w as never)
                    : transactionalIdempotency.reclaimExpiredLease(
                        s as never,
                        d as never,
                        w as never,
                      ),
              );
              install(
                runs as unknown as Record<string, unknown>,
                'record',
                (run, client) => {
                  if (client === undefined) return originalRecord(run as never);
                  if (options.failRunRecord) {
                    throw new Error('PlanningRun insert failed');
                  }
                  return transactionalRuns.record(run as never);
                },
              );
              try {
                const result = await work(scoped);
                for (const [k, v] of scoped.idempotency)
                  store.idempotency.set(k, v);
                const internalRuns = (
                  runs as unknown as { runs: Map<string, unknown> }
                ).runs;
                for (const [k, v] of (
                  transactionalRuns as unknown as { runs: Map<string, unknown> }
                ).runs) {
                  internalRuns.set(k, v);
                }
                return result;
              } finally {
                for (const restore of boundOperations) restore();
              }
            },
    });
    return {
      store,
      budget,
      idempotency,
      runs,
      events,
      service,
    };
  }

  it('new claim inserts runId NULL, creates one PlanningRun, then binds it', async () => {
    const { store, runs, service } = harness();
    await service.run(trusted.userId, baseInput, { idempotencyKey: key });
    const record = store.idempotency.get(scope)!;
    expect(record.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.status).toBe('completed');
    expect(record.resultRef).toBe(record.runId);
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      1,
    );
    expect(
      (runs as unknown as { runs: Map<string, unknown> }).runs.has(
        record.runId!,
      ),
    ).toBe(true);
  });

  it('failed guarded bind rolls back the claim and PlanningRun', async () => {
    const { idempotency, runs, service } = harness({
      failBind: true,
      transactional: true,
    });
    await expect(
      service.run(trusted.userId, baseInput, { idempotencyKey: key }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_IN_PROGRESS',
    });
    expect(await idempotency.findByScope(scope)).toBeNull();
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      0,
    );
  });

  it('PlanningRun creation failure rolls back the initial claim', async () => {
    const { idempotency, runs, service } = harness({
      failRunRecord: true,
      transactional: true,
    });
    await expect(
      service.run(trusted.userId, baseInput, { idempotencyKey: key }),
    ).rejects.toThrow('PlanningRun insert failed');
    expect(await idempotency.findByScope(scope)).toBeNull();
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      0,
    );
  });

  it('reclaim preserves the existing runId and never creates a second PlanningRun', async () => {
    const { store, idempotency, runs, service } = harness();
    await service.run(trusted.userId, baseInput, { idempotencyKey: key });
    const original = (await idempotency.findByScope(scope))!;
    const originalRunId = original.resultRef!;
    // Simulate expiry and reclaim by a new worker.
    store.idempotency.set(scope, {
      ...original,
      status: 'in-progress',
      resultRef: null,
      responseStatus: null,
      responseBody: null,
      workerId: 'worker-A',
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    const reclaimed = await idempotency.reclaimExpiredLease(
      scope,
      new Date(Date.now() + 60_000),
      'worker-B',
    );
    expect(reclaimed?.runId).toBe(originalRunId);
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      1,
    );
    expect(await runs.isOwnedBy(originalRunId, trusted.userId)).toBe(true);
  });

  it('a stale worker cannot complete after ownership was transferred', async () => {
    const { store, idempotency } = harness();
    await idempotency.claim(
      claimInput(fingerprint(baseInput), 'worker-A', 'run-1'),
    );
    const expired = (await idempotency.findByScope(scope))!;
    // Direct lease expiry simulation followed by reclaim.
    const storeRows = store.idempotency;
    storeRows.set(scope, {
      ...expired,
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    await idempotency.reclaimExpiredLease(
      scope,
      new Date(Date.now() + 60_000),
      'worker-B',
    );
    await expect(
      idempotency.complete({
        scope,
        workerId: 'worker-A',
        responseStatus: 200,
        responseBody: { runId: 'run-1' },
        resultRef: 'run-1',
      }),
    ).rejects.toThrow(/worker token/i);
  });

  it('same key and same semantic fingerprint while in progress conflicts without a second run', async () => {
    const { store, idempotency, runs, service } = harness({
      transactional: false,
    });
    // Establish a live in-progress claim owned by a different worker with a
    // bound runId. The second request uses a semantically identical but
    // JSONB-reordered fingerprint and must not create a second PlanningRun.
    const inProgressRunId = 'run-in-progress';
    await idempotency.claim(
      claimInput(fingerprint(baseInput), 'other-worker', inProgressRunId),
    );
    const recorded = (await idempotency.findByScope(scope))!;
    // Extend the lease so the first worker stays in progress for the replay.
    store.idempotency.set(scope, {
      ...recorded,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await runs.record({
      runId: inProgressRunId,
      ownerId: trusted.userId,
      groupId: null,
      createdAt: new Date(),
    });
    expect(store.idempotency.get(scope)?.status).toBe('in-progress');
    const reordered: PlanningRunInput = {
      amountVnd: baseInput.amountVnd,
      startingPoint: baseInput.startingPoint,
      hoursTo: baseInput.hoursTo,
      hoursFrom: baseInput.hoursFrom,
      groupId: baseInput.groupId,
      date: baseInput.date,
      prompt: baseInput.prompt,
    };
    await expect(
      service.run(trusted.userId, reordered, { idempotencyKey: key }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_IN_PROGRESS',
    });
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      1,
    );
    expect(store.idempotency.get(scope)?.runId).toBe(inProgressRunId);
  });

  it('same key and different semantic fingerprint concurrently conflicts with one run', async () => {
    const { runs, service } = harness({ transactional: false });
    const different = { ...baseInput, amountVnd: 999_999 };
    const outcomes = await Promise.allSettled([
      service.run(trusted.userId, baseInput, { idempotencyKey: key }),
      service.run(trusted.userId, different, { idempotencyKey: key }),
    ]);
    const rejections = outcomes.filter((o) => o.status === 'rejected');
    expect(rejections).toHaveLength(1);
    expect((rejections[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect((runs as unknown as { runs: Map<string, unknown> }).runs.size).toBe(
      1,
    );
  });
});
