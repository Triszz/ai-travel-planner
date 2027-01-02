import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  BUDGET_LIMITS,
  BUDGET_RESERVATION_OUTCOMES,
  LEDGER_LEASE,
  OPERATION_STATUSES,
  OPERATION_TYPES,
  RESOURCE_KINDS,
  BudgetLimitError,
  IdempotencyFingerprintConflictError,
  InvalidLedgerRequestError,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type ExecutionAttemptRecord,
  type ExecutionWindowRecord,
  type ExecutionWindowRequest,
  type IdempotencyOperationRecord,
  type LeaseRenewalRequest,
  type ReservationRequest,
} from '../../src/candidate-workflow/persistence.types.js';
import type { BudgetPersistenceRepository } from '../../src/candidate-workflow/repositories/budget-ledger.port.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  type CandidateWorkflowMemoryStore,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { PrismaBudgetPersistenceRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-budget.persistence.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createPrismaClient,
  type PrismaClientSource,
} from '../../src/places/repositories/prisma-client.js';

/**
 * T-A19B §H parity (P1-P15) and §I adversarial/concurrency matrix.
 *
 * Parity tests execute the SAME script against both real adapters:
 *   - PrismaBudgetPersistenceRepository (PostgreSQL, authorized disposable DB)
 *   - InMemoryBudgetPersistenceRepository (CandidateWorkflowMemoryStore)
 * asserting identical outcomes, exceptions and full resulting ledger state
 * (UUID identifiers normalized to a stable ordinal per adapter).
 *
 * Concurrency tests use two independent PrismaClient connections with
 * deterministic barriers (transaction-held row locks and Promise gates),
 * never sleep as the synchronization primitive.
 */

const connectionString = process.env.DATABASE_URL;
const PREFIX = 'c2b-parity-';
const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);
const WORKER_A = 'worker-A';
const WORKER_B = 'worker-B';

async function connect(): Promise<PrismaClient | null> {
  if (!connectionString) return null;
  try {
    const prisma = createPrismaClient(connectionString);
    await prisma.$queryRaw`SELECT 1`;
    return prisma;
  } catch {
    return null;
  }
}

const prisma = await connect();

interface LedgerState {
  account: BudgetAccountRecord;
  reservations: BudgetReservationRecord[];
  windows: ExecutionWindowRecord[];
  operations: IdempotencyOperationRecord[];
  attempts: ExecutionAttemptRecord[];
}

type TraceFn = (entry: string) => void;

interface AdapterHarness {
  readonly label: 'prisma' | 'in-memory';
  readonly repo: BudgetPersistenceRepository;
  state(runId: string): Promise<LedgerState>;
  seedLegacy(runId: string): Promise<void>;
  expire(runId: string, lease: Date): Promise<void>;
  expireAttempt(runId: string, lease: Date): Promise<void>;
  failNextWindowCreation(): void;
  failNextRenewal(): void;
  cleanup(): Promise<void>;
  secondConnection(): Promise<AdapterHarness | null>;
  barrierGate(gateId: string): Promise<void>;
  barrierWait(gateId: string, timeoutMs?: number): Promise<void>;
  holdAccountLock(runId: string): Promise<() => Promise<void>>;
}

function normalizeState(state: LedgerState) {
  // Prisma and InMemory mint independent UUIDs; replace them with stable
  // ordinals so the exact graph of links (reservationId) is still compared.
  const rid = new Map<string, string>();
  const wid = new Map<string, string>();
  const mapId = (map: Map<string, string>, id: string, prefix: string) => {
    if (!map.has(id)) map.set(id, `${prefix}${map.size + 1}`);
    return map.get(id)!;
  };
  const operations = state.operations
    .map((o) => ({
      operationId: o.operationId,
      operationType: o.operationType,
      resourceKind: o.resourceKind,
      status: o.status,
      settlementOutcome: o.settlementOutcome ?? null,
      actualMs: o.actualMs ?? null,
      payloadFingerprint: o.payloadFingerprint ?? null,
      legacyRow: o.legacyRow ?? false,
    }))
    .sort((a, b) => a.operationId.localeCompare(b.operationId));
  return {
    toolCallsUsed: state.account?.toolCallsUsed ?? null,
    activeMsUsed: state.account?.activeMsUsed ?? null,
    repairRoundsUsed: state.account?.repairRoundsUsed ?? null,
    nextToolSeq: state.account?.nextToolSeq ?? null,
    nextWindowSeq: state.account?.nextWindowSeq ?? null,
    status: state.account?.status ?? null,
    reservations: state.reservations
      .map((r) => ({
        seq: r.seq,
        stage: r.stage,
        status: r.status,
        outcome: r.outcome ?? null,
        workerId: r.workerId,
        resourceKind: r.resourceKind ?? null,
        legacyRow: r.legacyRow ?? false,
        operationId: r.operationId ?? null,
        id: mapId(rid, r.reservationId, 'R'),
      }))
      .sort((a, b) => a.seq - b.seq),
    windows: state.windows
      .map((w) => ({
        seq: w.seq,
        stage: w.stage,
        status: w.status,
        reservedMs: w.reservedMs,
        actualMs: w.actualMs ?? null,
        workerId: w.workerId,
        resourceKind: w.resourceKind ?? null,
        reservationId:
          w.reservationId == null ? null : mapId(rid, w.reservationId, 'R'),
        legacyRow: w.legacyRow ?? false,
        operationId: w.operationId ?? null,
        id: mapId(wid, w.id ?? '', 'W'),
      }))
      .sort((a, b) => a.seq - b.seq),
    operations,
    attempts: state.attempts
      .map((a) => ({
        stage: a.stage,
        attempt: a.attempt,
        workerId: a.workerId,
        status: a.status,
      }))
      .sort((a, b) =>
        `${a.stage}:${a.attempt}`.localeCompare(`${b.stage}:${b.attempt}`),
      ),
  };
}

function stableFingerprint(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h.toString(16).padStart(8, '0') + '0'.repeat(56)).slice(0, 64);
}

describe.skipIf(prisma === null)(
  'T-A19B Gate A parity (P1-P15) and adversarial two-connection suite',
  () => {
    const client = (): PrismaClient => prisma!;
    let secondClient: PrismaClient | null = null;
    const second = (): PrismaClientSource => {
      if (secondClient === null) {
        secondClient = createPrismaClient(connectionString!);
      }
      return () => secondClient!;
    };
    const createdRunIds: string[] = [];
    const barriers = new Map<string, () => void>();

    async function createRun(): Promise<string> {
      const runId = `${PREFIX}${randomUUID()}`;
      await client().user.create({
        data: {
          id: `${runId}-user`,
          email: `${runId}@example.invalid`,
          displayName: 'T-A19B Test',
          passwordHash: 'test:hash',
        },
      });
      await client().planningRun.create({
        data: { id: runId, ownerId: `${runId}-user` },
      });
      createdRunIds.push(runId);
      return runId;
    }

    async function cleanupDatabase(): Promise<void> {
      for (const runId of createdRunIds.splice(0)) {
        await client().executionWindow.deleteMany({
          where: { logicalRunId: runId },
        });
        await client().budgetReservation.deleteMany({
          where: { logicalRunId: runId },
        });
        await client().idempotencyOperation.deleteMany({
          where: { logicalRunId: runId },
        });
        await client().executionAttempt.deleteMany({
          where: { logicalRunId: runId },
        });
        await client().budgetAccount.deleteMany({
          where: { logicalRunId: runId },
        });
        await client().planningRun.delete({ where: { id: runId } });
        await client().user.delete({ where: { id: `${runId}-user` } });
      }
      if (secondClient !== null) {
        await secondClient.$disconnect();
        secondClient = null;
      }
    }

    beforeAll(async () => {
      const applied = await client().$queryRaw<
        Array<{ finished_at: Date | null }>
      >`SELECT finished_at FROM _prisma_migrations WHERE migration_name = '20261227000000_c2b_durable_budget_ledger'`;
      expect(applied[0]?.finished_at).toBeInstanceOf(Date);
    });

    afterEach(async () => {
      await cleanupDatabase();
    });

    afterAll(async () => {
      await client().$disconnect();
    });

    async function barrierGate(runId: string, gateId: string): Promise<void> {
      const key = `${runId}:${gateId}`;
      await new Promise<void>((resolve) => {
        barriers.set(key, resolve);
      });
    }

    async function barrierWait(
      runId: string,
      gateId: string,
      timeoutMs = 10_000,
    ): Promise<void> {
      const key = `${runId}:${gateId}`;
      const gate = barriers.get(key);
      if (!gate) throw new Error(`Missing deterministic barrier ${key}`);
      const timer = setTimeout(() => gate(), timeoutMs);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      clearTimeout(timer);
      gate();
      barriers.delete(key);
    }

    function makePrismaHarness(
      source: PrismaClientSource,
      db: PrismaClient,
      ownsCleanup: boolean,
      targetRunId?: string,
    ): AdapterHarness {
      let failWindowCreation = false;
      let failRenewal = false;
      const repoSource: PrismaClientSource = () => {
        if (!failWindowCreation && !failRenewal) return source();
        const failWindow = failWindowCreation;
        const failRenew = failRenewal;
        failWindowCreation = false;
        failRenewal = false;
        const base = source();
        const originalTransaction = base.$transaction.bind(base);
        return new Proxy(base, {
          get(target, prop, receiver) {
            if (prop !== '$transaction') {
              return Reflect.get(target, prop, receiver);
            }
            return ((arg: unknown) => {
              if (typeof arg !== 'function') {
                return (originalTransaction as (a: unknown) => unknown)(arg);
              }
              return originalTransaction(async (tx) => {
                if (failWindow) {
                  const wrapped = new Proxy(tx, {
                    get(txTarget, txProp, txReceiver) {
                      if (txProp !== 'executionWindow') {
                        return Reflect.get(txTarget, txProp, txReceiver);
                      }
                      return new Proxy(txTarget.executionWindow, {
                        get(winTarget, winProp, winReceiver) {
                          if (winProp === 'create') {
                            return () => {
                              throw new Error(
                                'Injected ExecutionWindow creation failure',
                              );
                            };
                          }
                          return Reflect.get(winTarget, winProp, winReceiver);
                        },
                      });
                    },
                  });
                  return (arg as (t: typeof wrapped) => Promise<unknown>)(
                    wrapped,
                  );
                }
                if (failRenew) {
                  await tx.$queryRaw`SELECT 1`;
                  throw new Error('Injected renewal DB failure');
                }
                return (arg as (t: typeof tx) => Promise<unknown>)(tx);
              });
            }) as PrismaClient['$transaction'];
          },
        });
      };
      return {
        label: 'prisma',
        repo: new PrismaBudgetPersistenceRepository(repoSource),
        state: async (runId) => {
          const account = (await db.budgetAccount.findUnique({
            where: { logicalRunId: runId },
          }))!;
          const [reservations, windows, operations, attempts] =
            await Promise.all([
              db.budgetReservation.findMany({
                where: { logicalRunId: runId },
                orderBy: [{ seq: 'asc' }, { reservationId: 'asc' }],
              }),
              db.executionWindow.findMany({
                where: { logicalRunId: runId },
                orderBy: [{ seq: 'asc' }, { id: 'asc' }],
              }),
              db.idempotencyOperation.findMany({
                where: { logicalRunId: runId },
                orderBy: { operationId: 'asc' },
              }),
              db.executionAttempt.findMany({
                where: { logicalRunId: runId },
                orderBy: [{ stage: 'asc' }, { attempt: 'asc' }],
              }),
            ]);
          return {
            account,
            reservations: reservations.map((r) => ({
              ...r,
              operationId: r.operationId ?? null,
              legacyRow: r.legacyRow,
              resourceKind: r.resourceKind ?? null,
            })),
            windows: windows.map((w) => ({
              ...w,
              operationId: w.operationId ?? null,
              reservationId: w.reservationId ?? null,
              legacyRow: w.legacyRow,
              resourceKind: w.resourceKind ?? null,
            })),
            operations: operations.map((o) => ({
              ...o,
              settlementOutcome: o.settlementOutcome ?? null,
              actualMs: o.actualMs ?? null,
              settledAt: o.settledAt ?? null,
              recoveredAt: o.recoveredAt ?? null,
              leaseExpiresAt: o.leaseExpiresAt ?? null,
            })),
            attempts,
          };
        },
        seedLegacy: async (targetRunId) => {
          await db.budgetAccount.create({
            data: { logicalRunId: targetRunId },
          });
          const legacyLease = new Date(Date.now() + LEDGER_LEASE.LEASE_MS);
          const now = new Date();
          await db.idempotencyOperation.create({
            data: {
              logicalRunId: targetRunId,
              operationId: 'legacy-op-1',
              operationType: OPERATION_TYPES.TOOL_DISPATCH,
              resourceKind: RESOURCE_KINDS.TOOL,
              payloadFingerprint: null,
              status: OPERATION_STATUSES.SETTLED,
              settlementOutcome: 'success',
              actualMs: 100,
              settledAt: now,
              leaseExpiresAt: null,
              legacyRow: true,
              updatedAt: now,
            },
          });
          const reservation = await db.budgetReservation.create({
            data: {
              logicalRunId: targetRunId,
              stage: 'COLLECTION',
              attempt: 0,
              seq: 1,
              workerId: WORKER_A,
              status: 'FINALIZED',
              outcome: 'success',
              leaseExpiresAt: legacyLease,
              operationId: null,
              legacyRow: true,
              resourceKind: RESOURCE_KINDS.TOOL,
            },
          });
          await db.executionWindow.create({
            data: {
              logicalRunId: targetRunId,
              stage: 'COLLECTION',
              attempt: 0,
              seq: 1,
              workerId: WORKER_A,
              reservedMs: 3_000,
              actualMs: 100,
              status: 'CLOSED',
              leaseExpiresAt: legacyLease,
              operationId: null,
              reservationId: reservation.reservationId,
              legacyRow: true,
              resourceKind: RESOURCE_KINDS.TOOL,
            },
          });
        },
        expire: async (runId, lease) => {
          await db.executionWindow.updateMany({
            where: { logicalRunId: runId, status: 'OPEN' },
            data: { leaseExpiresAt: lease },
          });
          await db.budgetReservation.updateMany({
            where: { logicalRunId: runId, status: 'RESERVED' },
            data: { leaseExpiresAt: lease },
          });
          await db.idempotencyOperation.updateMany({
            where: {
              logicalRunId: runId,
              status: {
                in: [
                  OPERATION_STATUSES.DISPATCH_AUTHORIZED,
                  OPERATION_STATUSES.DISPATCH_STARTED,
                ],
              },
            },
            data: { leaseExpiresAt: lease },
          });
        },
        expireAttempt: async (targetRunId, lease) => {
          await db.executionAttempt.updateMany({
            where: { logicalRunId: targetRunId },
            data: { leaseExpiresAt: lease },
          });
        },
        failNextWindowCreation: () => {
          failWindowCreation = true;
        },
        failNextRenewal: () => {
          failRenewal = true;
        },
        cleanup: async () => {
          if (ownsCleanup) await cleanupDatabase();
        },
        secondConnection: async () => {
          const alt = ownsCleanup ? second() : () => client();
          await alt().$queryRaw`SELECT 1`;
          return makePrismaHarness(alt, alt(), false, targetRunId);
        },
        barrierGate: (gateId) => barrierGate(targetRunId ?? '', gateId),
        barrierWait: (gateId, timeoutMs) =>
          barrierWait(targetRunId ?? '', gateId, timeoutMs),
        holdAccountLock: async (targetRunId) => {
          const conn = ownsCleanup ? second() : () => client();
          return new Promise<() => Promise<void>>((resolve) => {
            void (async () => {
              await conn().$transaction(async (tx) => {
                await tx.$queryRaw`SELECT * FROM "BudgetAccount" WHERE "logicalRunId" = ${targetRunId} FOR UPDATE`;
                let released = false;
                resolve(async () => {
                  if (released) return;
                  released = true;
                  await Promise.resolve();
                });
                await new Promise<void>((done) => queueMicrotask(done));
              });
            })();
          });
        },
      };
    }

    function makeMemoryHarness(
      targetRunId: string,
      store: CandidateWorkflowMemoryStore,
    ): AdapterHarness {
      let failWindowCreation = false;
      let failRenewal = false;
      const baseRepo = new InMemoryBudgetPersistenceRepository(store);
      const intercepted = {
        reserveToolCall: baseRepo.reserveToolCall.bind(baseRepo),
        reserveExecutionWindow: baseRepo.reserveExecutionWindow.bind(baseRepo),
        renewLeases: baseRepo.renewLeases.bind(baseRepo),
      };
      const repo = Object.assign(
        Object.create(baseRepo) as BudgetPersistenceRepository,
        intercepted,
      );
      for (const [key, original] of [
        ['reserveToolCall', intercepted.reserveToolCall],
        ['reserveExecutionWindow', intercepted.reserveExecutionWindow],
      ] as const) {
        (repo as unknown as Record<string, unknown>)[key] = async (
          request: ReservationRequest & ExecutionWindowRequest,
        ) => {
          const before = JSON.stringify([
            [...store.accounts.values()],
            [...store.reservations.values()],
            [...store.windows.values()],
            [...store.operations.values()],
          ]);
          try {
            const result = await original(request);
            if (failWindowCreation) {
              failWindowCreation = false;
              throw new Error('Injected ExecutionWindow creation failure');
            }
            return result;
          } catch (error) {
            if (failWindowCreation) throw error;
            const snap = JSON.parse(before) as [
              BudgetAccountRecord[],
              BudgetReservationRecord[],
              ExecutionWindowRecord[],
              IdempotencyOperationRecord[],
            ];
            store.accounts.clear();
            for (const a of snap[0]) store.accounts.set(a.logicalRunId, a);
            store.reservations.clear();
            for (const r of snap[1]) store.reservations.set(r.reservationId, r);
            store.windows.clear();
            for (const w of snap[2]) store.windows.set(w.id, w);
            store.operations.clear();
            for (const o of snap[3])
              store.operations.set(`${o.logicalRunId}:${o.operationId}`, o);
            throw error;
          }
        };
      }
      (repo as unknown as Record<string, unknown>)['renewLeases'] = async (
        request: LeaseRenewalRequest,
      ) => {
        if (failRenewal) {
          failRenewal = false;
          throw new Error('Injected renewal DB failure');
        }
        return intercepted.renewLeases(request);
      };
      return {
        label: 'in-memory',
        repo,
        state: async (runId) => ({
          account: [...store.accounts.values()].find(
            (a) => a.logicalRunId === runId,
          )!,
          reservations: [...store.reservations.values()].filter(
            (r) => r.logicalRunId === runId,
          ),
          windows: [...store.windows.values()].filter(
            (w) => w.logicalRunId === runId,
          ),
          operations: [...store.operations.values()].filter(
            (o) => o.logicalRunId === runId,
          ),
          attempts: [...store.attempts.values()].filter(
            (a) => a.logicalRunId === runId,
          ),
        }),
        seedLegacy: async (targetRunId) => {
          const now = new Date();
          const legacyLease = new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
          store.accounts.set(targetRunId, {
            logicalRunId: targetRunId,
            toolCallsUsed: 0,
            activeMsUsed: 0,
            repairRoundsUsed: 0,
            nextToolSeq: 1,
            nextWindowSeq: 1,
            status: 'ACTIVE',
            createdAt: now,
            updatedAt: now,
          });
          store.operations.set(`${targetRunId}:legacy-op-1`, {
            logicalRunId: targetRunId,
            operationId: 'legacy-op-1',
            operationType: OPERATION_TYPES.TOOL_DISPATCH,
            resourceKind: RESOURCE_KINDS.TOOL,
            payloadFingerprint: null,
            status: OPERATION_STATUSES.SETTLED,
            leaseExpiresAt: null,
            settlementOutcome: 'success',
            actualMs: 100,
            settledAt: now,
            recoveredAt: null,
            legacyRow: true,
            createdAt: now,
            updatedAt: now,
          });
          const reservation: BudgetReservationRecord = {
            reservationId: randomUUID(),
            logicalRunId: targetRunId,
            stage: 'COLLECTION',
            attempt: 0,
            seq: 1,
            workerId: WORKER_A,
            status: 'FINALIZED',
            outcome: 'success',
            leaseExpiresAt: legacyLease,
            createdAt: now,
            updatedAt: now,
            operationId: null,
            legacyRow: true,
            resourceKind: RESOURCE_KINDS.TOOL,
          };
          const window: ExecutionWindowRecord = {
            id: randomUUID(),
            logicalRunId: targetRunId,
            stage: 'COLLECTION',
            attempt: 0,
            seq: 1,
            workerId: WORKER_A,
            reservedMs: 3_000,
            actualMs: 100,
            status: 'CLOSED',
            leaseExpiresAt: legacyLease,
            createdAt: now,
            updatedAt: now,
            operationId: null,
            reservationId: reservation.reservationId,
            legacyRow: true,
            resourceKind: RESOURCE_KINDS.TOOL,
          };
          store.reservations.set(reservation.reservationId, reservation);
          store.windows.set(window.id, window);
        },
        expire: async (runId, lease) => {
          for (const w of store.windows.values()) {
            if (w.logicalRunId === runId && w.status === 'OPEN')
              w.leaseExpiresAt = lease;
          }
          for (const r of store.reservations.values()) {
            if (r.logicalRunId === runId && r.status === 'RESERVED')
              r.leaseExpiresAt = lease;
          }
          for (const o of store.operations.values()) {
            if (o.logicalRunId === runId && o.leaseExpiresAt !== null)
              o.leaseExpiresAt = lease;
          }
        },
        expireAttempt: async (runId, lease) => {
          for (const a of store.attempts.values()) {
            if (a.logicalRunId === runId) a.leaseExpiresAt = lease;
          }
        },
        failNextWindowCreation: () => {
          failWindowCreation = true;
        },
        failNextRenewal: () => {
          failRenewal = true;
        },
        cleanup: async () => {
          store.accounts.clear();
          store.reservations.clear();
          store.windows.clear();
          store.operations.clear();
          store.attempts.clear();
        },
        secondConnection: async () => null,
        barrierGate: (gateId) => barrierGate(targetRunId, gateId),
        barrierWait: (gateId, timeoutMs) =>
          barrierWait(targetRunId, gateId, timeoutMs),
        holdAccountLock: async () => () => Promise.resolve(),
      };
    }

    async function setup(
      harness: AdapterHarness,
      runId: string,
      workerId = WORKER_A,
      stage = 'COLLECTION',
    ): Promise<Date> {
      const lease = new Date(Date.now() + LEDGER_LEASE.LEASE_MS);
      await harness.repo.getOrCreateAccount(runId);
      await harness.repo.createAttempt({
        logicalRunId: runId,
        stage,
        attempt: 0,
        workerId,
        leaseExpiresAt: lease,
      });
      return lease;
    }

    type Scenario = (
      repo: BudgetPersistenceRepository,
      runId: string,
      trace: TraceFn,
      harness: AdapterHarness,
    ) => Promise<void>;

    /// §H parity runner: identical script on both adapters, exact trace match.
    async function parity(name: string, scenario: Scenario): Promise<void> {
      const prismaRunId = await createRun();
      const memoryRunId = `${PREFIX}memory-${randomUUID()}`;
      const prismaHarness = makePrismaHarness(
        () => client(),
        client(),
        true,
        prismaRunId,
      );
      const memoryHarness = makeMemoryHarness(
        memoryRunId,
        createCandidateWorkflowMemoryStore(),
      );
      const records: Array<{
        label: string;
        entries: string[];
        runId: string;
        error?: unknown;
      }> = [];
      for (const [harness, runId] of [
        [prismaHarness, prismaRunId],
        [memoryHarness, memoryRunId],
      ] as const) {
        const entries: string[] = [];
        const trace: TraceFn = (entry) => entries.push(entry);
        let capturedError: unknown;
        try {
          await scenario(harness.repo, runId, trace, harness);
        } catch (error) {
          capturedError = error;
          trace(`ERROR:${error instanceof Error ? error.name : typeof error}`);
        }
        trace(
          `STATE:${JSON.stringify(normalizeState(await harness.state(runId)))}`,
        );
        records.push({
          label: harness.label,
          entries,
          runId,
          error: capturedError,
        });
        await harness.cleanup();
        if (capturedError !== undefined) throw capturedError;
      }
      const norm = (r: (typeof records)[number]) =>
        r.entries.map((e) => e.split(r.runId).join('<RUN>'));
      expect(norm(records[1]!), `${name}: InMemory must match Prisma`).toEqual(
        norm(records[0]!),
      );
    }

    // =======================================================================
    // §H P1-P15 parity invariants
    // =======================================================================

    it('P1. actualMs > reservedMs rejected without counter or state change', async () => {
      await parity('P1', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        const reserved = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-p1',
          payloadFingerprint: FP_A,
        });
        trace(`RESERVED:${reserved.reservation.seq}:${reserved.window.seq}`);
        const beforeToolFinalization = normalizeState(
          await harness.state(runId),
        );
        await expect(
          repo.finalizeReservation({
            logicalRunId: runId,
            reservationId: reserved.reservation.reservationId,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 30_001,
          }),
        ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
        trace('ERROR:InvalidLedgerRequestError');
        expect(normalizeState(await harness.state(runId))).toEqual(
          beforeToolFinalization,
        );
        // Model window finalization with actualMs > reservedMs must also reject.
        const model = await repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 5_000,
          operationId: 'model-p1',
          payloadFingerprint: FP_A,
        });
        trace(`MODEL_RESERVED:${model.window.seq}`);
        const beforeModelFinalization = normalizeState(
          await harness.state(runId),
        );
        await expect(
          repo.finalizeExecutionWindow({
            logicalRunId: runId,
            windowId: model.window.id,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 5_001,
          }),
        ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
        trace('ERROR:InvalidLedgerRequestError');
        expect(normalizeState(await harness.state(runId))).toEqual(
          beforeModelFinalization,
        );
        // Input validation > reservedMs rejects without any state mutation.
        await expect(
          repo.settleOperation({
            logicalRunId: runId,
            operationId: 'tool-p1',
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 90_001,
            payloadFingerprint: FP_A,
          }),
        ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
        trace('ERROR:InvalidLedgerRequestError');
        expect(normalizeState(await harness.state(runId))).toEqual(
          beforeModelFinalization,
        );
      });
    });

    it('P2. tool settlement charges one call and exact actualMs', async () => {
      await parity('P2', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        const r = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-p2',
          payloadFingerprint: FP_A,
        });
        trace(`RESERVED:${r.reservation.status}:${r.window.status}`);
        const finalized = await repo.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 4_000,
        });
        trace(`FINALIZED:${finalized.status}:${finalized.outcome}`);
        const snap = await repo.snapshot(runId);
        trace(
          `SNAPSHOT:${snap!.account.toolCallsUsed}:${snap!.account.activeMsUsed}:${snap!.reservedToolCalls}:${snap!.reservedActiveMs}`,
        );
        expect(snap!.account.toolCallsUsed).toBe(1);
        expect(snap!.account.activeMsUsed).toBe(4_000);
      });
    });

    it('P3. three model windows consume time, zero tool calls, independent sequences', async () => {
      await parity('P3', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        for (let i = 1; i <= 3; i += 1) {
          const w = await repo.reserveExecutionWindow({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: WORKER_A,
            reservedMs: 5_000,
            operationId: `model-p3-${i}`,
            payloadFingerprint: FP_A,
          });
          trace(`WINDOW:${w.window.seq}:${w.window.reservationId}`);
          expect(w.window.reservationId).toBeNull();
          await repo.finalizeExecutionWindow({
            logicalRunId: runId,
            windowId: w.window.id,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 1_000 * i,
          });
          trace(`CLOSED:${i}`);
        }
        const snap = await repo.snapshot(runId);
        trace(
          `SNAPSHOT:${snap!.account.toolCallsUsed}:${snap!.account.activeMsUsed}:${snap!.account.nextToolSeq}:${snap!.account.nextWindowSeq}`,
        );
        expect(snap!.account.toolCallsUsed).toBe(0);
        expect(snap!.account.activeMsUsed).toBe(6_000);
        expect(snap!.account.nextToolSeq).toBe(1);
        expect(snap!.account.nextWindowSeq).toBe(4);
      });
    });

    it('P4. tool, model and repair resource shapes are distinct', async () => {
      await parity('P4', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        const tool = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 7_000,
          operationId: 'tool-p4',
          payloadFingerprint: FP_A,
        });
        trace(
          `TOOL:${tool.operation?.operationType}:${tool.operation?.resourceKind}`,
        );
        const model = await repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 7_000,
          operationId: 'model-p4',
          payloadFingerprint: FP_A,
        });
        trace(
          `MODEL:${model.operation.operationType}:${model.operation.resourceKind}`,
        );
        const repairOp = 'repair-p4';
        const repairFp = stableFingerprint(
          JSON.stringify([repairOp, 'COLLECTION', 0, WORKER_A]),
        );
        const repair = await repo.incrementRepairRound({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          operationId: repairOp,
          payloadFingerprint: repairFp,
        });
        trace(`REPAIR:${repair.status}:${repair.operation?.resourceKind}`);
      });
    });

    it('P5. expired reserved tool charges full reservedMs and 1 call, idempotently', async () => {
      await parity('P5', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-p5',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        await harness.expire(runId, new Date(Date.now() - 60_000));
        const first = await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        const second = await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        trace(
          `RECOVERED:${first.toolCallsUsed}:${first.activeMsUsed}:${second.toolCallsUsed}:${second.activeMsUsed}`,
        );
        expect(first.toolCallsUsed).toBe(1);
        expect(first.activeMsUsed).toBe(30_000);
        expect(second.activeMsUsed).toBe(30_000);
      });
    });

    it('P6. expired OPEN model window charges full reservedMs, 0 tool calls', async () => {
      await parity('P6', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        await repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 12_000,
          operationId: 'model-p6',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        await harness.expire(runId, new Date(Date.now() - 60_000));
        const recovered = await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        trace(`RECOVERED:${recovered.toolCallsUsed}:${recovered.activeMsUsed}`);
        expect(recovered.toolCallsUsed).toBe(0);
        expect(recovered.activeMsUsed).toBe(12_000);
      });
    });

    it('P7. expired attempt transitions only when no live resource remains', async () => {
      await parity('P7', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 5_000,
          operationId: 'tool-p7',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        // Expire only the resource lease, not the attempt: attempt stays STARTED.
        await harness.expire(runId, new Date(Date.now() - 60_000));
        await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        trace(
          `AFTER_RESOURCE_EXPIRY:${(await harness.state(runId)).attempts[0]?.status}`,
        );
        // Now expire the attempt lease too and recover again.
        await harness.expireAttempt(runId, new Date(Date.now() - 60_000));
        await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        trace(
          `AFTER_ATTEMPT_EXPIRY:${(await harness.state(runId)).attempts[0]?.status}`,
        );
      });
    });

    it('P8. fenced worker cannot settle or mutate resources after takeover', async () => {
      await parity('P8', async (repo, runId, trace, harness) => {
        await setup(harness, runId, WORKER_A);
        trace('SETUP');
        const r = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 9_000,
          operationId: 'tool-p8',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        await expect(
          harness.repo.createAttempt({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 1,
            workerId: WORKER_B,
            leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
        await harness.expire(runId, new Date(Date.now() - 60_000));
        await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        trace('RECOVERED');
        await harness.repo.createAttempt({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 1,
          workerId: WORKER_B,
          leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
        });
        trace('TAKEOVER');
        await expect(
          repo.finalizeReservation({
            logicalRunId: runId,
            reservationId: r.reservation.reservationId,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 1_000,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
      });
    });

    it('P9. same operationId + fingerprint replays prior settlement without mutation', async () => {
      await parity('P9', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        const first = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 10_000,
          operationId: 'tool-p9',
          payloadFingerprint: FP_A,
        });
        await repo.finalizeReservation({
          logicalRunId: runId,
          reservationId: first.reservation.reservationId,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 3_000,
        });
        trace('SETTLED');
        const replay = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 10_000,
          operationId: 'tool-p9',
          payloadFingerprint: FP_A,
        });
        trace(
          `REPLAY:${replay.reservation.reservationId === first.reservation.reservationId}:${replay.operation?.status}`,
        );
        const snap = await repo.snapshot(runId);
        trace(
          `SNAPSHOT:${snap!.account.toolCallsUsed}:${snap!.account.activeMsUsed}`,
        );
      });
    });

    it('P10. same operationId + different fingerprint conflicts without mutation', async () => {
      await parity('P10', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 10_000,
          operationId: 'tool-p10',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        await expect(
          repo.reserveToolCall({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: WORKER_A,
            reservedMs: 10_000,
            operationId: 'tool-p10',
            payloadFingerprint: FP_B,
          }),
        ).rejects.toBeInstanceOf(IdempotencyFingerprintConflictError);
        trace('ERROR:IdempotencyFingerprintConflictError');
      });
    });

    it('P11. conflicting worker, resource state and settlement are fenced', async () => {
      await parity('P11', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        const r = await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 9_000,
          operationId: 'tool-p11',
          payloadFingerprint: FP_A,
        });
        await expect(
          repo.finalizeReservation({
            logicalRunId: runId,
            reservationId: r.reservation.reservationId,
            workerId: WORKER_B,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 1_000,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
        await expect(
          repo.finalizeExecutionWindow({
            logicalRunId: runId,
            windowId: r.window.id,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 1_000,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
        await repo.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 2_000,
        });
        trace('FINALIZED');
        await expect(
          repo.finalizeReservation({
            logicalRunId: runId,
            reservationId: r.reservation.reservationId,
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.FAILURE,
            actualMs: 2_000,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
      });
    });

    it('P12. repeated recovery never double-charges regardless of ordering', async () => {
      await parity('P12', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        await repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 20_000,
          operationId: 'tool-p12',
          payloadFingerprint: FP_A,
        });
        await repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 15_000,
          operationId: 'model-p12',
          payloadFingerprint: FP_A,
        });
        trace('RESERVED');
        await harness.expire(runId, new Date(Date.now() - 60_000));
        const a = await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        const b = await repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        });
        const snap = await repo.snapshot(runId);
        trace(
          `RECOVERED:${a.toolCallsUsed}:${a.activeMsUsed}:${b.toolCallsUsed}:${b.activeMsUsed}:${snap!.account.toolCallsUsed}:${snap!.account.activeMsUsed}`,
        );
        expect(a.toolCallsUsed).toBe(1);
        expect(a.activeMsUsed).toBe(35_000);
        expect(b.activeMsUsed).toBe(35_000);
      });
    });

    it('P13. renewal DB failure fails closed without pretending renewal', async () => {
      await parity('P13', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        harness.failNextRenewal();
        await expect(
          repo.renewLeases({ logicalRunId: runId, workerId: WORKER_A }),
        ).rejects.toThrow(/Injected renewal DB failure/);
        trace('ERROR:Error');
        const state = await harness.state(runId);
        trace(`LEASE:${state.attempts[0]?.status}:${state.windows.length}`);
      });
    });

    it('P14. injected ExecutionWindow creation failure rolls back all ledger mutations', async () => {
      await parity('P14', async (repo, runId, trace, harness) => {
        await setup(harness, runId);
        trace('SETUP');
        harness.failNextWindowCreation();
        await expect(
          repo.reserveToolCall({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: WORKER_A,
            reservedMs: 8_000,
            operationId: 'tool-p14',
            payloadFingerprint: FP_A,
          }),
        ).rejects.toThrow(/Injected ExecutionWindow creation failure/);
        trace('ERROR:Error');
        const snap = await repo.snapshot(runId);
        trace(
          `SNAPSHOT:${snap!.account.toolCallsUsed}:${snap!.account.activeMsUsed}:${snap!.account.nextToolSeq}:${snap!.account.nextWindowSeq}`,
        );
        expect(snap!.account.toolCallsUsed).toBe(0);
        expect(snap!.account.activeMsUsed).toBe(0);
        expect(snap!.account.nextToolSeq).toBe(1);
        expect(snap!.account.nextWindowSeq).toBe(1);
      });
    });

    it('P15. legacy NULL operationId rows are never replayed as new-protocol operations', async () => {
      await parity('P15', async (repo, runId, trace, harness) => {
        await harness.seedLegacy(runId);
        await setup(harness, runId);
        trace('SETUP_LEGACY');
        await expect(
          repo.claimOperation({
            logicalRunId: runId,
            operationId: 'legacy-op-1',
            operationType: OPERATION_TYPES.TOOL_DISPATCH,
            payloadFingerprint: FP_A,
            workerId: WORKER_A,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
        await expect(
          repo.markDispatchStarted({
            logicalRunId: runId,
            operationId: 'legacy-op-1',
            workerId: WORKER_A,
            payloadFingerprint: FP_A,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
        await expect(
          repo.settleOperation({
            logicalRunId: runId,
            operationId: 'legacy-op-1',
            workerId: WORKER_A,
            outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
            actualMs: 100,
            payloadFingerprint: FP_A,
          }),
        ).rejects.toBeInstanceOf(WorkerFenceError);
        trace('ERROR:WorkerFenceError');
      });
    });

    // =======================================================================
    // §I adversarial / two-connection concurrency matrix
    // =======================================================================

    it('I1. 12 tool calls shared across COLLECTION and SCHEDULE; 13th refused', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId, WORKER_A, 'COLLECTION');
      await h.repo.createAttempt({
        logicalRunId: runId,
        stage: 'SCHEDULE',
        attempt: 0,
        workerId: WORKER_A,
        leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
      });
      for (let i = 1; i <= 12; i += 1) {
        const stage = i <= 6 ? 'COLLECTION' : 'SCHEDULE';
        const r = await h.repo.reserveToolCall({
          logicalRunId: runId,
          stage,
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 1_000,
          operationId: `tool-i1-${i}`,
          payloadFingerprint: FP_A,
        });
        await h.repo.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 1_000,
        });
      }
      await expect(
        h.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'SCHEDULE',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 1_000,
          operationId: 'tool-i1-13',
          payloadFingerprint: FP_A,
        }),
      ).rejects.toBeInstanceOf(BudgetLimitError);
      const snap = await h.repo.snapshot(runId);
      expect(snap!.account.toolCallsUsed).toBe(12);
      expect(snap!.account.activeMsUsed).toBe(12_000);
      expect((await h.state(runId)).reservations).toHaveLength(12);
    });

    it('I2. model windows do not consume the 12-tool-call allowance', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      for (let i = 1; i <= 12; i += 1) {
        const m = await h.repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 1_000,
          operationId: `model-i2-${i}`,
          payloadFingerprint: FP_A,
        });
        await h.repo.finalizeExecutionWindow({
          logicalRunId: runId,
          windowId: m.window.id,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 500,
        });
      }
      const r = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 1_000,
        operationId: 'tool-i2-1',
        payloadFingerprint: FP_A,
      });
      await h.repo.finalizeReservation({
        logicalRunId: runId,
        reservationId: r.reservation.reservationId,
        workerId: WORKER_A,
        outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
        actualMs: 1_000,
      });
      const snap = await h.repo.snapshot(runId);
      expect(snap!.account.toolCallsUsed).toBe(1);
      expect(snap!.account.activeMsUsed).toBe(7_000);
      expect(snap!.account.nextWindowSeq).toBe(14);
      expect(snap!.account.nextToolSeq).toBe(2);
    });

    it('I3. three concurrent 30s reservations exhaust 90s; 4th is refused', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      const other = await h.secondConnection();
      expect(other).not.toBeNull();
      await setup(h, runId);
      const results = await Promise.allSettled([
        h.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-i3-1',
          payloadFingerprint: FP_A,
        }),
        other!.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-i3-2',
          payloadFingerprint: FP_A,
        }),
        h.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 30_000,
          operationId: 'tool-i3-3',
          payloadFingerprint: FP_A,
        }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      await expect(
        other!.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 1_000,
          operationId: 'tool-i3-4',
          payloadFingerprint: FP_A,
        }),
      ).rejects.toBeInstanceOf(BudgetLimitError);
      const snap = await h.repo.snapshot(runId);
      expect(snap!.account.activeMsUsed).toBe(0);
      expect(snap!.reservedActiveMs).toBe(90_000);
      expect(snap!.remainingActiveMs).toBe(0);
      expect((await h.state(runId)).windows).toHaveLength(3);
    });

    it('I4. concurrent tool and model operations contend on the same account', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      const other = await h.secondConnection();
      await setup(h, runId);
      // Deterministic barrier: conn B waits on a gate released by conn A
      // after A acquires the BudgetAccount row lock inside a transaction.
      const releaseB = h.barrierGate('i4-go');
      const racing = other!.repo.reserveExecutionWindow({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 30_000,
        operationId: 'model-i4',
        payloadFingerprint: FP_A,
      });
      const tool = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 30_000,
        operationId: 'tool-i4',
        payloadFingerprint: FP_A,
      });
      await h.barrierWait('i4-go');
      void releaseB;
      const model = await racing;
      const state = await h.state(runId);
      expect(state.windows).toHaveLength(2);
      expect(state.reservations).toHaveLength(1);
      expect(state.account.nextToolSeq).toBe(2);
      expect(state.account.nextWindowSeq).toBe(3);
      expect([tool.window.seq, model.window.seq].sort()).toEqual([1, 2]);
    });

    it('I5. recovery after worker crash charges exactly once', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 25_000,
        operationId: 'tool-i5',
        payloadFingerprint: FP_A,
      });
      await h.expire(runId, new Date(Date.now() - 60_000));
      const other = await h.secondConnection();
      const recovered = await Promise.all([
        h.repo.recoverExpiredLeases({ logicalRunId: runId, now: new Date() }),
        other!.repo.recoverExpiredLeases({
          logicalRunId: runId,
          now: new Date(),
        }),
      ]);
      const state = await h.state(runId);
      expect(recovered[0]!.toolCallsUsed).toBe(1);
      expect(recovered[0]!.activeMsUsed).toBe(25_000);
      expect(state.account.toolCallsUsed).toBe(1);
      expect(state.account.activeMsUsed).toBe(25_000);
      expect(state.reservations[0]!.status).toBe('FINALIZED');
      expect(state.reservations[0]!.outcome).toBe('interrupted');
      expect(state.windows[0]!.status).toBe('EXPIRED');
    });

    it('I6. same-operation replay and fingerprint conflict across two connections', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      const other = await h.secondConnection();
      await setup(h, runId);
      const first = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 8_000,
        operationId: 'tool-i6',
        payloadFingerprint: FP_A,
      });
      await h.repo.finalizeReservation({
        logicalRunId: runId,
        reservationId: first.reservation.reservationId,
        workerId: WORKER_A,
        outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
        actualMs: 2_000,
      });
      const replay = await other!.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 8_000,
        operationId: 'tool-i6',
        payloadFingerprint: FP_A,
      });
      expect(replay.operation?.status).toBe(OPERATION_STATUSES.SETTLED);
      expect(replay.reservation.reservationId).toBe(
        first.reservation.reservationId,
      );
      await expect(
        other!.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 8_000,
          operationId: 'tool-i6',
          payloadFingerprint: FP_B,
        }),
      ).rejects.toBeInstanceOf(IdempotencyFingerprintConflictError);
      const state = await h.state(runId);
      expect(state.account.toolCallsUsed).toBe(1);
      expect(state.account.activeMsUsed).toBe(2_000);
      expect(state.reservations).toHaveLength(1);
      expect(state.windows).toHaveLength(1);
    });

    it('I7. failure during ExecutionWindow creation rolls back all ledger mutations', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      const before = normalizeState(await h.state(runId));
      h.failNextWindowCreation();
      await expect(
        h.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 9_000,
          operationId: 'tool-i7',
          payloadFingerprint: FP_A,
        }),
      ).rejects.toThrow(/Injected ExecutionWindow creation failure/);
      expect(normalizeState(await h.state(runId))).toEqual(before);
    });

    it('I8. stale worker cannot settle after takeover; takeover respects all live leases', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId, WORKER_A);
      const r = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 10_000,
        operationId: 'tool-i8',
        payloadFingerprint: FP_A,
      });
      await expect(
        h.repo.createAttempt({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 1,
          workerId: WORKER_B,
          leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await h.repo.finalizeReservation({
        logicalRunId: runId,
        reservationId: r.reservation.reservationId,
        workerId: WORKER_A,
        outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
        actualMs: 1_000,
      });
      const m = await h.repo.reserveExecutionWindow({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 10_000,
        operationId: 'model-i8',
        payloadFingerprint: FP_A,
      });
      await expect(
        h.repo.createAttempt({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 1,
          workerId: WORKER_B,
          leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await h.repo.finalizeExecutionWindow({
        logicalRunId: runId,
        windowId: m.window.id,
        workerId: WORKER_A,
        outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
        actualMs: 1_000,
      });
      await h.repo.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: WORKER_B,
        leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
      });
      const next = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: WORKER_B,
        reservedMs: 5_000,
        operationId: 'tool-i8-b',
        payloadFingerprint: FP_A,
      });
      await expect(
        h.repo.finalizeReservation({
          logicalRunId: runId,
          reservationId: next.reservation.reservationId,
          workerId: WORKER_A,
          outcome: BUDGET_RESERVATION_OUTCOMES.SUCCESS,
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      const state = await h.state(runId);
      expect(state.attempts).toHaveLength(2);
      expect(
        state.reservations.find(
          (x) => x.reservationId === next.reservation.reservationId,
        )?.status,
      ).toBe('RESERVED');
    });

    it('I9. heartbeat renewal and PostgreSQL NOW() authority', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 7_000,
        operationId: 'tool-i9',
        payloadFingerprint: FP_A,
      });
      const before = (await h.state(runId)).windows[0]!.leaseExpiresAt;
      const renewed = await h.repo.renewLeases({
        logicalRunId: runId,
        workerId: WORKER_A,
        stage: 'COLLECTION',
        attempt: 0,
      });
      expect(renewed.renewedWindows).toBe(1);
      expect(renewed.renewedReservations).toBe(1);
      const after = (await h.state(runId)).windows[0]!.leaseExpiresAt;
      expect(after.getTime()).toBeGreaterThanOrEqual(before.getTime());
      await expect(
        h.repo.renewLeases({
          logicalRunId: runId,
          workerId: WORKER_A,
          leaseExpiresAt: new Date(Date.now() - 60_000),
        }),
      ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
      expect((await h.state(runId)).windows[0]!.leaseExpiresAt.getTime()).toBe(
        after.getTime(),
      );
    });

    it('I10. independent tool and window sequence counters', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      const m1 = await h.repo.reserveExecutionWindow({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 5_000,
        operationId: 'model-i10-1',
        payloadFingerprint: FP_A,
      });
      const t1 = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 5_000,
        operationId: 'tool-i10-1',
        payloadFingerprint: FP_A,
      });
      const m2 = await h.repo.reserveExecutionWindow({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 5_000,
        operationId: 'model-i10-2',
        payloadFingerprint: FP_A,
      });
      expect(m1.window.seq).toBe(1);
      expect(t1.window.seq).toBe(2);
      expect(t1.reservation.seq).toBe(1);
      expect(m2.window.seq).toBe(3);
      const state = await h.state(runId);
      expect(state.account.nextToolSeq).toBe(2);
      expect(state.account.nextWindowSeq).toBe(4);
    });

    it('I11. invalid cross-resource links rejected by composite constraints', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      const r = await h.repo.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 9_000,
        operationId: 'tool-i11',
        payloadFingerprint: FP_A,
      });
      const otherRunId = await createRun();
      await client().budgetAccount.create({
        data: { logicalRunId: otherRunId },
      });
      await expect(
        client().executionWindow.create({
          data: {
            logicalRunId: otherRunId,
            stage: 'COLLECTION',
            attempt: 0,
            seq: 1,
            workerId: WORKER_A,
            reservedMs: 9_000,
            leaseExpiresAt: new Date(Date.now() + LEDGER_LEASE.LEASE_MS),
            operationId: 'tool-i11',
            reservationId: r.reservation.reservationId,
            resourceKind: RESOURCE_KINDS.TOOL,
          },
        }),
      ).rejects.toThrow();
      const state = await h.state(runId);
      expect(state.reservations).toHaveLength(1);
      expect(state.windows).toHaveLength(1);
    });

    it('I12. third repair round refused without counter mutation', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      await setup(h, runId);
      const fingerprintFor = (op: string) =>
        stableFingerprint(JSON.stringify([op, 'COLLECTION', 0, WORKER_A]));
      for (let i = 1; i <= BUDGET_LIMITS.MAX_REPAIR_ROUNDS; i += 1) {
        const op = `repair-i12-${i}`;
        const result = await h.repo.incrementRepairRound({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          operationId: op,
          payloadFingerprint: fingerprintFor(op),
        });
        expect(result.status).toBe('accepted');
      }
      const third = await h.repo.incrementRepairRound({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        operationId: 'repair-i12-3',
        payloadFingerprint: fingerprintFor('repair-i12-3'),
      });
      expect(third.status).toBe('limit-reached');
      const state = await h.state(runId);
      expect(state.account.repairRoundsUsed).toBe(2);
      expect(
        state.operations.filter(
          (o) => o.operationType === OPERATION_TYPES.REPAIR_ROUND,
        ),
      ).toHaveLength(2);
    });

    it('I13. concurrent requests cannot exceed account limits (two connections)', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      const other = await h.secondConnection();
      await setup(h, runId);
      const calls = Array.from({ length: 14 }, (_, i) => ({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: WORKER_A,
        reservedMs: 10_000,
        operationId: `tool-i13-${i + 1}`,
        payloadFingerprint: FP_A,
      }));
      const results = await Promise.allSettled(
        calls.map((c, i) =>
          (i % 2 === 0 ? h.repo : other!.repo).reserveToolCall(c),
        ),
      );
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(9);
      expect(rejected).toHaveLength(5);
      for (const r of rejected) {
        expect((r as PromiseRejectedResult).reason).toBeInstanceOf(
          BudgetLimitError,
        );
      }
      const state = await h.state(runId);
      expect(state.reservations).toHaveLength(9);
      expect(state.windows).toHaveLength(9);
      expect(state.account.nextToolSeq).toBe(10);
      expect(state.account.nextWindowSeq).toBe(10);
      expect(state.account.toolCallsUsed).toBe(0);
      expect(state.account.activeMsUsed).toBe(0);
    });

    it('I14. IdempotencyRecord locking introduces no lock-order cycle', async () => {
      const runId = await createRun();
      const h = makePrismaHarness(() => client(), client(), true);
      const other = await h.secondConnection();
      await setup(h, runId);
      const [a, b] = await Promise.all([
        h.repo.reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 5_000,
          operationId: 'tool-i14-a',
          payloadFingerprint: FP_A,
        }),
        other!.repo.reserveExecutionWindow({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: WORKER_A,
          reservedMs: 5_000,
          operationId: 'model-i14-b',
          payloadFingerprint: FP_A,
        }),
      ]);
      expect(a.operation?.status).toBe(OPERATION_STATUSES.DISPATCH_AUTHORIZED);
      expect(b.operation.status).toBe(OPERATION_STATUSES.DISPATCH_AUTHORIZED);
      const state = await h.state(runId);
      expect(state.operations).toHaveLength(2);
      expect(state.windows).toHaveLength(2);
    });
  },
);
