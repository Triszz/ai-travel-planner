import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { PrismaClientSource } from '../../src/places/repositories/prisma-client.js';
import {
  createPrismaAlertHistoryStore,
  createPrismaEvaluationLog,
  createPrismaLease,
  createPrismaTelemetryAppender,
  createPrismaTelemetryStore,
} from '../../src/observability/prisma-stores.js';
import { createDurableTelemetrySink } from '../../src/observability/sink.js';
import { buildTelemetryEvent } from '../../src/observability/event.js';
import {
  evaluateAlert,
  replayHistory,
} from '../../src/observability/alerting.js';
import { evaluateSlo } from '../../src/observability/slo.js';
import { evaluateOnce } from '../../src/observability/evaluator.js';
import type { MetricEvent } from '../../src/observability/metrics.js';

/**
 * Durable observability storage (PostgreSQL integration).
 *
 * Every case writes with one set of store instances and reads with a brand
 * new set built over a second client source, so a value cached in an object
 * cannot pass for a database write. Rows are tagged with a random run id and
 * deleted at the end; no existing row is touched.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 */

const connectionString = process.env.DATABASE_URL;

async function createClient(): Promise<PrismaClient | null> {
  if (!connectionString) {
    return null;
  }

  try {
    const { createPrismaClient } =
      await import('../../src/places/repositories/prisma-client.js');
    const prisma = createPrismaClient(connectionString);

    await prisma.$queryRaw`SELECT 1`;

    return prisma;
  } catch {
    return null;
  }
}

const prisma = await createClient();

/**
 * The evaluated instant.
 *
 * Every alert id, dedupe key and window end is derived from it, so two spec
 * files that share one database must not share one value: with a fixed
 * instant they write the same alert rows, and the first file's cleanup
 * deletes what the other is still asserting on (ODS-04 and ODS-07 failed
 * exactly that way when run in parallel). A per-run instant keeps each file's
 * rows its own, and the arithmetic is unchanged: everything is relative to it.
 */
const NOW =
  Date.parse('2026-12-20T00:00:00.000Z') +
  Math.floor(Math.random() * 1_000_000) * 1000;
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

/** A run that completed in `durationMs`. */
function runEvents(runId: string, durationMs: number): MetricEvent[] {
  return [
    {
      timestamp: at(-120_000),
      eventName: 'run.started',
      runId,
      attributes: {},
    },
    {
      timestamp: at(-60_000),
      eventName: 'run.completed',
      runId,
      durationMs,
      attributes: {},
    },
  ];
}

/** The same events as valid telemetry, written through the real builder. */
function telemetryEvents(
  events: readonly MetricEvent[],
): NonNullable<ReturnType<typeof buildTelemetryEvent>>[] {
  return events.map((event) => {
    // The fixtures only use catalog events; the cast states that, and the
    // builder still rejects anything that is not a valid one.
    const built = buildTelemetryEvent(
      event.eventName as Parameters<typeof buildTelemetryEvent>[0],
      {
        ...(event.runId === undefined ? {} : { runId: event.runId }),
        ...(event.durationMs === undefined
          ? {}
          : { durationMs: event.durationMs }),
      },
      event.timestamp,
    );

    if (built === null) {
      throw new Error('the fixture event must be valid');
    }

    return built;
  });
}

describe.skipIf(prisma === null)(
  'observability storage across store instances (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const source: PrismaClientSource = () => client();
    // A second source, to prove nothing is shared in memory.
    const freshSource: PrismaClientSource = () => client();

    const createdRunIds: string[] = [];
    const createdAlertIds: string[] = [];
    const leaseName = `it-lease-${randomUUID()}`;

    function newRunId(): string {
      const runId = `it-${randomUUID()}`;

      createdRunIds.push(runId);

      return runId;
    }

    afterAll(async () => {
      await client().telemetryEvent.deleteMany({
        where: { runId: { in: createdRunIds } },
      });
      await client().alertHistory.deleteMany({
        where: { alertId: { in: createdAlertIds } },
      });
      await client().observabilityLease.deleteMany({
        where: { name: leaseName },
      });
      await client().$disconnect();
    });

    it('ODS-01: telemetry is readable by a new store instance', async () => {
      const runId = newRunId();
      const sink = createDurableTelemetrySink(
        createPrismaTelemetryAppender(source),
      );

      for (const built of telemetryEvents(runEvents(runId, 500))) {
        sink(built);
      }

      // Wait for the queued writes.
      await new Promise((resolve) => setTimeout(resolve, 100));

      // A brand new store over a new source: only the database can hold it.
      const read = await createPrismaTelemetryStore(freshSource).read();

      expect(read.error).toBeNull();

      const mine = read.events.filter((event) => event.runId === runId);

      expect(mine.map((event) => event.eventName)).toEqual([
        'run.started',
        'run.completed',
      ]);
      // The stored payload is the same shape the JSONL reader produces.
      expect(mine[1]?.durationMs).toBe(500);
    });

    it('ODS-02: the SLO sees the stored events, so the dashboard and the evaluator agree', async () => {
      const runIds = Array.from({ length: 10 }, () => newRunId());
      const appender = createPrismaTelemetryAppender(source);

      for (const [index, runId] of runIds.entries()) {
        for (const built of telemetryEvents(
          runEvents(runId, index < 3 ? 100 : 90_000),
        )) {
          await appender.append(built);
        }
      }

      const store = createPrismaTelemetryStore(freshSource);
      const read = await store.read();
      // The window holds every run created by this suite, so the state is
      // decided by the minimum sample size and the ratio, not by emptiness.
      const slo = evaluateSlo(
        read.events.filter((event) => runIds.includes(event.runId as string)),
        NOW,
      );

      expect(slo.eligible).toBe(10);
      expect(slo.good).toBe(3);
      expect(slo.state).toBe('BREACHED');
    });

    it('ODS-03: alert history is readable by a new store instance', async () => {
      const history = createPrismaAlertHistoryStore(source);
      const slo = evaluateSlo(
        Array.from({ length: 10 }, (_, index) =>
          runEvents(`it-slo-${index}`, index < 2 ? 100 : 90_000),
        ).flat(),
        NOW,
      );
      const evaluation = evaluateAlert(
        { open: null, lastEvaluatedAt: null, lastState: null },
        slo,
      );
      const record = evaluation.record;

      expect(record).not.toBeNull();
      createdAlertIds.push((record as NonNullable<typeof record>).alertId);

      expect(
        await history.append(record as NonNullable<typeof record>),
      ).toEqual({
        ok: true,
      });

      const read = await createPrismaAlertHistoryStore(freshSource).read();

      expect(
        read.find(
          (entry) =>
            entry.alertId === (record as NonNullable<typeof record>).alertId,
        )?.status,
      ).toBe('firing');
    });

    it('ODS-04: the same transition cannot be recorded twice', async () => {
      const history = createPrismaAlertHistoryStore(source);
      const slo = evaluateSlo(
        Array.from({ length: 10 }, (_, index) =>
          runEvents(`it-slo-${index}`, index < 2 ? 100 : 90_000),
        ).flat(),
        NOW + 1000,
      );
      const record = evaluateAlert(
        { open: null, lastEvaluatedAt: null, lastState: null },
        slo,
      ).record as NonNullable<ReturnType<typeof evaluateAlert>['record']>;

      createdAlertIds.push(record.alertId);

      const first = await history.append(record);
      // A retry after a timeout recomputes the same entry.
      const second = await history.append(record);

      expect(first).toEqual({ ok: true });
      expect(second).toEqual({ ok: true, duplicate: true });

      const rows = await client().alertHistory.count({
        where: { alertId: record.alertId },
      });

      expect(rows).toBe(1);
    });

    it('ODS-05: only one of two concurrent evaluators takes the lease', async () => {
      const leaseA = createPrismaLease(source, leaseName);
      const leaseB = createPrismaLease(freshSource, leaseName);

      const [a, b] = await Promise.all([
        leaseA.acquire('a', NOW, 60_000),
        leaseB.acquire('b', NOW, 60_000),
      ]);

      // Exactly one wins, whichever it is.
      expect([a === null, b === null].filter(Boolean)).toHaveLength(1);

      await a?.release();
      await b?.release();
    });

    it('ODS-06: an expired lease can be taken, and a live one cannot', async () => {
      const lease = createPrismaLease(source, leaseName);
      const held = await lease.acquire('first', NOW, 1000);

      expect(held).not.toBeNull();
      expect(await lease.acquire('second', NOW + 500, 1000)).toBeNull();
      // After the expiry the crashed holder no longer blocks anyone.
      const reclaimed = await lease.acquire('second', NOW + 5000, 1000);

      expect(reclaimed).not.toBeNull();
      // Released, so the next case starts from a free lease.
      await reclaimed?.release();
      expect(
        await client().observabilityLease.count({ where: { name: leaseName } }),
      ).toBe(0);
    });

    it('ODS-07: a concurrent evaluator is skipped, not duplicated', async () => {
      const runId = newRunId();
      const appender = createPrismaTelemetryAppender(source);

      for (let index = 0; index < 10; index += 1) {
        for (const built of telemetryEvents(
          runEvents(`${runId}-${index}`, 90_000),
        )) {
          await appender.append(built);
        }
      }

      const telemetry = createPrismaTelemetryStore(source);
      const history = createPrismaAlertHistoryStore(source);
      const lease = createPrismaLease(source, leaseName);
      const log = createPrismaEvaluationLog(source);


      // Hold the first evaluator inside telemetry.read() after it has
      // acquired the lease. This makes the second acquisition deterministic.
      let signalReadStarted!: () => void;
      const readStarted = new Promise<void>((resolve) => {
        signalReadStarted = resolve;
      });

      let unblockRead!: () => void;
      const readGate = new Promise<void>((resolve) => {
        unblockRead = resolve;
      });

      const blockingTelemetry = {
        async read() {
          signalReadStarted();
          await readGate;

          return telemetry.read();
        },
      };

      const firstPromise = evaluateOnce({
        telemetry: blockingTelemetry,
        history,
        lease,
        log,
        source: 'production',
        now: () => NOW,
        holder: 'concurrent-a',
      });

      // The first evaluator has acquired the lease and is now waiting.
      await readStarted;

      // The second evaluator must be rejected while the first holds the lease.
      const second = await evaluateOnce({
        telemetry,
        history,
        lease,
        log,
        source: 'production',
        now: () => NOW,
        holder: 'concurrent-b',
      });

      // Allow the first evaluator to finish and release its lease.
      unblockRead();

      const first = await firstPromise;
      const outcomes = [first.outcome, second.outcome].sort();

      // One did the work, the other did nothing: never two openings.
      expect(
        outcomes.filter((outcome) => outcome === 'skipped_locked'),
      ).toHaveLength(1);

      const openings = (await history.read()).filter(
        (entry) =>
          entry.transition === 'opened' &&
          entry.windowEnd === new Date(NOW).toISOString(),
      );

      expect(openings).toHaveLength(1);
      createdAlertIds.push(...openings.map((entry) => entry.alertId));

      // The history still replays to one consistent state.
      const state = replayHistory(await history.read());

      expect(state.lastState).not.toBeNull();
    });

    it('ODS-08: the last evaluation is readable by a new log instance', async () => {
      const latest = await createPrismaEvaluationLog(freshSource).latest();

      expect(latest).not.toBeNull();
      expect(latest?.source).toBe('production');
      expect(latest?.evaluatedAt).toMatch(/Z$/);
    });
  },
);
