import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { WorkerFenceError } from '../../src/candidate-workflow/persistence.types.js';
import { PrismaBudgetPersistenceRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-budget.persistence.js';
import { PrismaIdempotencyRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-idempotency.repository.js';
import {
  PrismaCandidateItemRepository,
  PrismaCandidateShortlistRepository,
} from '../../src/candidate-workflow/repositories/prisma/prisma-shortlist.repositories.js';
import { idempotencyScope } from '../../src/candidate-workflow/repositories/prisma/prisma-mappers.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createPrismaClient,
  type PrismaClientSource,
} from '../../src/places/repositories/prisma-client.js';

/**
 * T-A15 / C2-A PostgreSQL concurrency and legacy-compatibility integration.
 *
 * Every test creates its own uniquely identified rows and deletes exactly
 * those rows in `finally`, so no persistent fixture data is left behind.
 * Two independent PrismaClient connections are used for every racing pair so
 * two real PostgreSQL backends contend on the same row/unique index.
 *
 * This proves persistence primitives only. No budget enforcement, state
 * machine orchestration, pin semantics or H1 gate are exercised here.
 */

const connectionString = process.env.DATABASE_URL;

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

describe.skipIf(prisma === null)(
  'C2-A candidate workflow additive persistence (PostgreSQL integration)',
  () => {
    const client = (): PrismaClient => prisma!;
    const shortlists = new PrismaCandidateShortlistRepository(() => client());
    const items = new PrismaCandidateItemRepository(() => client());
    const budget = new PrismaBudgetPersistenceRepository(() => client());
    const idempotency = new PrismaIdempotencyRepository(() => client());
    const plans = new PrismaPlanRepository(() => client());

    const createdUserIds: string[] = [];
    const createdRunIds: string[] = [];
    const createdPlanIds: string[] = [];
    const createdGroupIds: string[] = [];
    const createdPlaceIds: string[] = [];
    const createdReportIds: string[] = [];
    const createdScopeKeys: string[] = [];
    let secondClient: PrismaClient | null = null;

    const second = (): PrismaClientSource => {
      if (secondClient === null) {
        secondClient = createPrismaClient(connectionString!);
      }
      return () => secondClient!;
    };

    /// Every required legacy/dataset record is created by the test itself
    /// with a unique `c2a-` prefix, so the suite never depends on ambient rows.
    async function createPlace(): Promise<string> {
      const id = `c2a-place-${randomUUID()}`;
      await client().place.create({
        data: {
          id,
          name: 'C2-A Test Place',
          category: 'park',
          categoryVi: 'công viên',
          district: 'District 1',
          address: 'Test Street',
          lat: 10.82,
          lon: 106.63,
          coordPrecision: 'exact',
          description: 'Synthetic test fixture',
          indoorOutdoor: 'outdoor',
          ticketPriceVnd: 0,
          priceLevel: 0,
          typicalDurationMin: 60,
          interests: [],
          sources: [],
        },
      });
      createdPlaceIds.push(id);
      return id;
    }

    async function createUser(): Promise<string> {
      const id = `c2a-user-${randomUUID()}`;
      await client().user.create({
        data: {
          id,
          email: `${id}@example.invalid`,
          displayName: 'C2-A Test',
          passwordHash: 'test:hash',
        },
      });
      createdUserIds.push(id);
      return id;
    }

    async function createRun(ownerId: string, groupId: string | null = null) {
      const id = `c2a-run-${randomUUID()}`;
      await client().planningRun.create({
        data: { id, ownerId, groupId },
      });
      createdRunIds.push(id);
      return id;
    }

    async function cleanup() {
      await client().budgetAccount.deleteMany({
        where: { logicalRunId: { startsWith: 'c2a-run-' } },
      });
      await client().idempotencyRecord.deleteMany({
        where: { ownerId: { startsWith: 'c2a-user-' } },
      });
      createdScopeKeys.length = 0;
      if (createdReportIds.length > 0) {
        await client().problemReport.deleteMany({
          where: { id: { in: createdReportIds.splice(0) } },
        });
      }
      if (createdPlanIds.length > 0) {
        const ids = createdPlanIds.splice(0);
        await client().publication.deleteMany({
          where: { planId: { in: ids } },
        });
        await client().plan.updateMany({
          where: { id: { in: ids } },
          data: { currentRevisionId: null },
        });
        await client().planRevision.deleteMany({
          where: { planId: { in: ids } },
        });
        await client().plan.deleteMany({ where: { id: { in: ids } } });
      }
      if (createdGroupIds.length > 0) {
        await client().group.deleteMany({
          where: { id: { in: createdGroupIds.splice(0) } },
        });
      }
      if (createdRunIds.length > 0) {
        await client().idempotencyOperation.deleteMany({
          where: { logicalRunId: { in: createdRunIds } },
        });
        await client().candidateShortlist.deleteMany({
          where: { runId: { in: createdRunIds } },
        });
        await client().budgetAccount.deleteMany({
          where: { logicalRunId: { in: createdRunIds } },
        });
        await client().planningRun.deleteMany({
          where: { id: { in: createdRunIds.splice(0) } },
        });
      }
      if (createdPlaceIds.length > 0) {
        await client().place.deleteMany({
          where: { id: { in: createdPlaceIds.splice(0) } },
        });
      }
      if (createdUserIds.length > 0) {
        await client().user.deleteMany({
          where: { id: { in: createdUserIds.splice(0) } },
        });
      }
      if (secondClient !== null) {
        await secondClient.$disconnect();
        secondClient = null;
      }
    }
    beforeAll(async () => {
      // Confirm the migration is recorded and all seven tables exist.
      const applied = await client().$queryRaw<
        Array<{ finished_at: Date | null }>
      >`
        SELECT finished_at FROM _prisma_migrations
        WHERE migration_name = '20261226230000_candidate_workflow_persistence'
      `;
      expect(applied[0]?.finished_at).toBeInstanceOf(Date);
      const tables = await client().$queryRaw<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public'
          AND tablename IN (
            'CandidateShortlist', 'CandidateItem', 'BudgetAccount',
            'BudgetReservation', 'ExecutionWindow', 'ExecutionAttempt',
            'IdempotencyRecord'
          )
      `;
      expect(tables).toHaveLength(7);
    });

    afterEach(async () => {
      await cleanup();
    });

    afterAll(async () => {
      await client().$disconnect();
    });

    it('1-5. keeps legacy PlanningRun, Plan, PlanRevision, Publication and ProblemReport intact', async () => {
      const ownerId = await createUser();
      const placeId = await createPlace();
      const runId = await createRun(ownerId);
      const legacyRun = await client().planningRun.findUnique({
        where: { id: runId },
      });
      expect(legacyRun?.ownerId).toBe(ownerId);
      expect(legacyRun?.groupId).toBeNull();
      expect(await shortlists.findByRunId(runId)).toBeNull();

      const groupId = `c2a-group-${randomUUID()}`;
      createdGroupIds.push(groupId);
      const legacyPlanId = `c2a-legacy-plan-${randomUUID()}`;
      const legacyRevId = `c2a-legacy-rev-${randomUUID()}`;
      const legacyPubId = `c2a-legacy-pub-${randomUUID()}`;
      createdPlanIds.push(legacyPlanId);
      await client().group.create({
        data: {
          id: groupId,
          name: 'C2-A Legacy Group',
          totalBudgetVnd: 1_000_000,
          ownerId,
        },
      });
      await client().plan.create({
        data: {
          id: legacyPlanId,
          ownerId,
          groupId,
          currentRevisionNumber: 1,
          status: 'draft',
        },
      });
      await client().planRevision.create({
        data: {
          id: legacyRevId,
          planId: legacyPlanId,
          revisionNumber: 1,
          content: { days: [] },
          etag: 'c2a-legacy-etag',
        },
      });
      await client().plan.update({
        where: { id: legacyPlanId },
        data: { currentRevisionId: legacyRevId },
      });
      await client().publication.create({
        data: {
          id: legacyPubId,
          planId: legacyPlanId,
          groupId,
          revisionId: legacyRevId,
          publishedBy: ownerId,
          snapshot: { days: [] },
          responseBody: { ok: true },
        },
      });
      const reportId = `c2a-report-${randomUUID()}`;
      createdReportIds.push(reportId);
      await client().problemReport.create({
        data: {
          id: reportId,
          reporterId: ownerId,
          placeId,
          category: 'closed',
          detail: 'Synthetic legacy problem report fixture',
          runId,
          dedupeKey: `${ownerId}:${placeId}:closed:${runId}`,
        },
      });

      const existingPlans = await client().plan.findMany({ take: 2 });
      expect(existingPlans.length).toBeGreaterThan(0);
      for (const plan of existingPlans) {
        expect(plan.shortlistRunId).toBeNull();
      }
      const existingPlan = existingPlans[0]!;
      const revisions = await client().planRevision.count({
        where: { planId: existingPlan.id },
      });
      expect(revisions).toBeGreaterThan(0);
      const publications = await client().publication.findMany({ take: 1 });
      expect(publications.length).toBeGreaterThan(0);
      const problems = await client().problemReport.findMany({ take: 1 });
      expect(problems.length).toBeGreaterThan(0);
      const loaded = await plans.findById(existingPlan.id);
      expect(loaded?.shortlistRunId ?? null).toBeNull();

      const planId = `c2a-plan-${randomUUID()}`;
      const revId = `c2a-rev-${randomUUID()}`;
      const pubId = `c2a-pub-${randomUUID()}`;
      const groupId2 = `c2a-group-${randomUUID()}`;
      createdPlanIds.push(planId);
      createdGroupIds.push(groupId2);
      await client().group.create({
        data: {
          id: groupId2,
          name: 'C2-A Group',
          totalBudgetVnd: 1_000_000,
          ownerId,
        },
      });
      try {
        await client().plan.create({
          data: {
            id: planId,
            ownerId,
            groupId: groupId2,
            currentRevisionNumber: 1,
            status: 'draft',
          },
        });
        await client().planRevision.create({
          data: {
            id: revId,
            planId,
            revisionNumber: 1,
            content: { days: [] },
            etag: 'c2a-etag',
          },
        });
        await client().plan.update({
          where: { id: planId },
          data: { currentRevisionId: revId },
        });
        await client().publication.create({
          data: {
            id: pubId,
            planId,
            groupId: groupId2,
            revisionId: revId,
            publishedBy: ownerId,
            snapshot: { days: [] },
            responseBody: { ok: true },
          },
        });
        const pub = await client().publication.findUnique({
          where: { id: pubId },
          include: { revision: true, plan: true },
        });
        expect(pub?.plan.shortlistRunId).toBeNull();
        expect(pub?.revision.id).toBe(revId);
        await client().publication.delete({ where: { id: pubId } });
      } finally {
        await client().plan.updateMany({
          where: { id: planId },
          data: { currentRevisionId: null },
        });
        await client().plan.deleteMany({ where: { id: planId } });
        await client().group.delete({ where: { id: groupId2 } });
      }
    });

    it('6. enforces one shortlist per PlanningRun under concurrent creation', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      const other = second()();
      const attempts = await Promise.allSettled([
        shortlists.create({
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        }),
        new PrismaCandidateShortlistRepository(second()).create({
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        }),
      ]);
      const successes = attempts.filter((a) => a.status === 'fulfilled');
      const failures = attempts.filter((a) => a.status === 'rejected');
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(
        await client().candidateShortlist.count({ where: { runId } }),
      ).toBe(1);
      const created = (
        successes[0] as PromiseFulfilledResult<{
          ownerId: string;
          groupId: string | null;
        }>
      ).value;
      expect(created.ownerId).toBe(ownerId);
      expect(created.groupId).toBeNull();
      await other.$disconnect();
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });

    it('8b. rolls the shortlist back when its items cannot be stored', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      await expect(
        shortlists.inTransaction(async (tx) => {
          const created = await shortlists.create(
            { runId, ownerId, groupId: null, status: 'READY' },
            tx,
          );
          await items.createMany(
            [
              {
                shortlistId: created.id,
                placeId: `c2a-missing-${randomUUID()}`,
                ordinal: 1,
                scores: {},
                reasoning: {},
                provenance: {},
              },
            ],
            tx,
          );
        }),
      ).rejects.toThrow();
      expect(await shortlists.findByRunId(runId)).toBeNull();
    });
    it('7-8. enforces duplicate place, ordinal and stable candidate identity', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      const placeId = await createPlace();
      const created = await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      const candidateId = randomUUID();
      const first = await items.createMany([
        {
          candidateId,
          shortlistId: created.id,
          placeId,
          ordinal: 0,
          scores: { [ownerId]: 9 },
          reasoning: { [ownerId]: 'first' },
          provenance: { tool: 'search_places' },
        },
      ]);
      expect(first[0]?.candidateId).toBe(candidateId);
      expect((await items.findByCandidateId(candidateId))?.ordinal).toBe(0);

      await expect(
        items.createMany([
          {
            shortlistId: created.id,
            placeId,
            ordinal: 1,
            scores: {},
            reasoning: {},
            provenance: {},
          },
        ]),
      ).rejects.toThrow(/Duplicate/);
      await expect(
        items.createMany([
          {
            shortlistId: created.id,
            placeId: await createPlace(),
            ordinal: 0,
            scores: {},
            reasoning: {},
            provenance: {},
          },
        ]),
      ).rejects.toThrow(/Duplicate/);
      const fkRows = await client().$queryRaw<
        Array<{ conname: string; confdeltype: string }>
      >`
        SELECT conname, confdeltype::text FROM pg_constraint
        WHERE conrelid = '"CandidateItem"'::regclass AND contype = 'f'
          AND conname = 'CandidateItem_placeId_fkey'
      `;
      expect(fkRows[0]?.confdeltype).toBe('r'); // RESTRICT
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });

    it('9. serializes conflicting shortlist updates via SELECT ... FOR UPDATE', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      const created = await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      const other = second()();
      const shortlistsB = new PrismaCandidateShortlistRepository(second());

      // Hold a row lock on connection A while B waits on the same row.
      let bWork: Promise<unknown> | null = null;
      try {
        await client().$transaction(async (tx) => {
          await shortlists.lockByRunId(tx, runId);
          let bFinished = false;
          bWork = shortlistsB
            .updateState({
              runId,
              expectedVersion: created.version,
              status: 'READY',
            })
            .then(() => {
              bFinished = true;
            });

          await new Promise((resolve) => setTimeout(resolve, 120));
          expect(bFinished).toBe(false);
          const waiter = await other.$queryRaw<
            Array<{ wait_event_type: string | null }>
          >`
            SELECT wait_event_type FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
          `;
          expect(waiter.length).toBeGreaterThan(0);
        });
        await bWork;
      } finally {
        if (bWork !== null) await bWork;
      }
      const final = await shortlists.findByRunId(runId);
      expect(final?.status).toBe('READY');
      expect(final?.version).toBe(2);
      await expect(
        shortlists.updateState({
          runId,
          expectedVersion: 1,
          status: 'CONFIRMED',
        }),
      ).rejects.toThrow(/version conflict/i);
      await other.$disconnect();
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });

    it('10-11. serializes reservations under BudgetAccount lock and rejects duplicate identity', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      await budget.getOrCreateAccount(runId);
      const lease = new Date(Date.now() + 86_400_000);
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: lease,
      });
      const other = second()();
      const budgetB = new PrismaBudgetPersistenceRepository(second());
      const request = {
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: lease,
        reservedMs: 9_000,
      };
      // Independent PostgreSQL backends contend on the same BudgetAccount row.
      const [firstResult, secondResult] = await Promise.all([
        budget.reserveToolCall(request),
        budgetB.reserveToolCall(request),
      ]);
      expect(firstResult.reservation.seq).not.toBe(
        secondResult.reservation.seq,
      );
      const finalAccount = await budget.lockAccount(client(), runId);
      expect(finalAccount?.toolCallsUsed).toBe(0);
      expect(finalAccount?.nextToolSeq).toBe(3);
      expect(finalAccount?.nextWindowSeq).toBe(3);
      const snapshot = await budget.snapshot(runId);
      expect(snapshot?.reservedToolCalls).toBe(2);
      expect(snapshot?.reservedActiveMs).toBe(18_000);

      await expect(
        budget.reserveToolCall({ ...request, seq: 1, windowSeq: 1 }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(2);
      await other.$disconnect();
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });
    it('12. prevents a stale worker from finalizing a newer fencing token', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      await budget.getOrCreateAccount(runId);
      const lease = new Date(Date.now() + 86_400_000);
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: lease,
      });
      const reserved = await budget.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: lease,
        reservedMs: 9_000,
      });
      const settled = await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: reserved.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'success',
        actualMs: 1_000,
      });
      expect(settled.status).toBe('FINALIZED');
      expect((await budget.snapshot(runId))?.account.activeMsUsed).toBe(1_000);
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      // Stale worker-A cannot finalize a reservation under the newer token.
      const next = await budget.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
        reservedMs: 9_000,
      });
      await expect(
        budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: next.reservation.reservationId,
          workerId: 'worker-A',
          outcome: 'success',
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await expect(
        budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: reserved.reservation.reservationId,
          workerId: 'worker-B',
          outcome: 'success',
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      expect(
        (
          await client().budgetReservation.findUnique({
            where: { reservationId: next.reservation.reservationId },
          })
        )?.status,
      ).toBe('RESERVED');
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });
    it('13-14. enforces one durable IdempotencyRecord per scope and detects fingerprint conflicts', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      const endpoint = 'POST /planning-runs/:runId/shortlist/confirm';
      const key = `c2a-key-${randomUUID()}`;
      const scope = idempotencyScope(ownerId, endpoint, key);
      createdScopeKeys.push(scope);
      const lease = new Date(Date.now() + 600_000);
      const expires = new Date(Date.now() + 3_600_000);
      const input = {
        ownerId,
        endpoint,
        idempotencyKey: key,
        runId,
        workerId: 'worker-A',
        fingerprint: { runId, version: 2 },
        leaseExpiresAt: lease,
        expiresAt: expires,
      };
      const other = second()();
      const idemB = new PrismaIdempotencyRepository(second());
      const first = await idempotency.claim(input);
      const claimedByB = await idemB.claim({ ...input, workerId: 'worker-B' });
      expect(first.scope).toBe(scope);
      expect(claimedByB.scope).toBe(scope);
      expect(first.workerId).toBe('worker-A');
      expect(claimedByB.workerId).toBe('worker-A');
      await expect(idempotency.claim(input)).resolves.toMatchObject({ scope });
      await expect(
        idemB.claim({ ...input, fingerprint: { runId, version: 4 } }),
      ).rejects.toThrow(/fingerprint conflict/i);
      expect(await client().idempotencyRecord.count({ where: { scope } })).toBe(
        1,
      );
      await expect(
        idempotency.assertFingerprint(scope, { runId, version: 4 }),
      ).rejects.toThrow(/fingerprint conflict/i);
      const completed = await idempotency.complete({
        scope,
        workerId: 'worker-A',
        responseStatus: 200,
        responseBody: { status: 'CONFIRMED' },
        resultRef: '2',
      });
      expect(completed.responseBody).toEqual({ status: 'CONFIRMED' });
      expect(completed.resultRef).toBe('2');
      await client().idempotencyRecord.delete({ where: { scope } });
      await other.$disconnect();
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });

    it('15. recovers expired leases transactionally without touching newer workers', async () => {
      const ownerId = await createUser();
      const runId = await createRun(ownerId);
      await shortlists.create({
        runId,
        ownerId,
        groupId: null,
        status: 'COLLECTING',
      });
      await budget.getOrCreateAccount(runId);
      const expired = new Date(Date.now() - 60_000);
      const live = new Date(Date.now() + 600_000);
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'stale-worker',
        leaseExpiresAt: live,
      });
      const reserved = await budget.reserveToolCall({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'stale-worker',
        reservedMs: 9_000,
      });
      // Simulate a crashed worker: reservation/window lease expired while
      // its fencing attempt still has a live lease.
      await client().executionWindow.updateMany({
        where: { logicalRunId: runId, status: 'OPEN' },
        data: { leaseExpiresAt: expired },
      });
      await client().budgetReservation.updateMany({
        where: { logicalRunId: runId, status: 'RESERVED' },
        data: { leaseExpiresAt: expired },
      });
      // The reservation/window lease has expired while the attempt still
      // holds a live fencing token: a crash/interrupt between dispatch and
      // finalization is exactly what conservative recovery must settle.
      const recovered = await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(Date.now() + 2_000),
      });
      // Charged once on recovery: full 9_000 ms for the expired OPEN window.
      expect(recovered.activeMsUsed).toBe(9_000);
      const row = await client().budgetReservation.findUnique({
        where: { reservationId: reserved.reservation.reservationId },
      });
      expect(row?.status).toBe('FINALIZED');
      expect(row?.outcome).toBe('interrupted');
      await expect(
        budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: reserved.reservation.reservationId,
          workerId: 'stale-worker',
          outcome: 'success',
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await client().candidateShortlist.deleteMany({ where: { runId } });
    });
    it('16. leaves no persistent C2-A fixture data behind', async () => {
      const counts = await client().$queryRaw<
        Array<{
          shortlists: bigint;
          items: bigint;
          accounts: bigint;
          reservations: bigint;
          windows: bigint;
          attempts: bigint;
          idempotency: bigint;
        }>
      >`
        SELECT
          (SELECT count(*) FROM "CandidateShortlist") AS shortlists,
          (SELECT count(*) FROM "CandidateItem") AS items,
          (SELECT count(*) FROM "BudgetAccount") AS accounts,
          (SELECT count(*) FROM "BudgetReservation") AS reservations,
          (SELECT count(*) FROM "ExecutionWindow") AS windows,
          (SELECT count(*) FROM "ExecutionAttempt") AS attempts,
          (SELECT count(*) FROM "IdempotencyRecord") AS idempotency
      `;
      const row = counts[0]!;
      expect(Number(row.shortlists)).toBe(0);
      expect(Number(row.items)).toBe(0);
      expect(Number(row.accounts)).toBe(0);
      expect(Number(row.reservations)).toBe(0);
      expect(Number(row.windows)).toBe(0);
      expect(Number(row.attempts)).toBe(0);
      expect(Number(row.idempotency)).toBe(0);
    });
  },
);
