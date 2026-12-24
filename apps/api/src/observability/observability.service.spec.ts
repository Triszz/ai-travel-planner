import { describe, expect, it } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { createMemoryAlertHistoryStore } from './alerting.js';
import type { MetricEvent } from './metrics.js';
import {
  ObservabilityService,
  OBSERVABILITY_LIMITS,
} from './observability.service.js';
import type { TelemetryRead, TelemetryStore } from './telemetry-store.js';
import { createMemoryEvaluationLog } from './file-evaluator.js';
import type { EvaluationLease, EvaluationRecord } from './evaluator.js';

const NOW = Date.parse('2026-12-20T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

function storeOf(events: readonly MetricEvent[]): TelemetryStore {
  const read: TelemetryRead = {
    events,
    parseErrors: [],
    linesKept: events.length,
    modifiedAt: at(-1000),
    error: null,
  };

  return { read: async () => read };
}

const freeLease: EvaluationLease = {
  acquire: async () => ({ release: async () => undefined }),
};

function service(
  events: readonly MetricEvent[],
  now: number = NOW,
): ObservabilityService {
  return new ObservabilityService(
    storeOf(events),
    createMemoryAlertHistoryStore(),
    () => now,
    freeLease,
    createMemoryEvaluationLog(),
    'file',
    { configured: true, intervalMinutes: 15 },
  );
}

function run(
  runId: string,
  offsetMs: number,
  durationMs = 1000,
): MetricEvent[] {
  return [
    {
      timestamp: at(offsetMs),
      eventName: 'run.started',
      runId,
      attributes: {},
    },
    {
      timestamp: at(offsetMs + 500),
      eventName: 'run.completed',
      runId,
      durationMs,
      attributes: {},
    },
  ];
}

describe('metrics read model', () => {
  it('OV-01: it returns the aggregator output, not its own formula', async () => {
    const view = await service([
      ...run('r1', -60_000),
      ...run('r2', -120_000),
    ]).metrics({});

    expect(view.metrics.runCount).toBe(2);
    expect(view.metrics.plansPerHour).toHaveLength(1);
    expect(view.metrics.planDurationMs.p50).toBe(1000);
    expect(view.metrics.dataQuality.complete).toBe(true);
  });

  it('OV-02: the window is reported with its timezone', async () => {
    const view = await service([]).metrics({});

    expect(view.timezone).toBe('UTC');
    expect(view.rangeEnd).toBe(at(0));
    expect(view.rangeStart).toBe(at(-OBSERVABILITY_LIMITS.defaultRangeMs));
  });

  it('OV-03: an explicit range filters the events', async () => {
    const view = await service([
      ...run('old', -48 * 60 * 60 * 1000),
      ...run('new', -60_000),
    ]).metrics({
      from: at(-2 * 60 * 60 * 1000),
      to: at(0),
    });

    expect(view.metrics.runCount).toBe(1);
  });

  it('OV-04: a range longer than the cap is rejected', async () => {
    await expect(
      service([]).metrics({ from: at(-8 * 24 * 60 * 60 * 1000), to: at(0) }),
    ).rejects.toThrow(ProblemDetailsException);
  });

  it('OV-05: a reversed range is rejected', async () => {
    await expect(
      service([]).metrics({ from: at(0), to: at(-1000) }),
    ).rejects.toThrow(ProblemDetailsException);
  });

  it('OV-06: a malformed instant is rejected', async () => {
    await expect(service([]).metrics({ from: 'yesterday' })).rejects.toThrow(
      ProblemDetailsException,
    );
  });

  it('OV-07: an empty dataset is empty, with no fabricated numbers', async () => {
    const view = await service([]).metrics({});

    expect(view.metrics.runCount).toBe(0);
    expect(view.metrics.planDurationMs.p50).toBeNull();
    expect(view.metrics.toolStructure.rate).toBeNull();
    expect(view.slo.state).toBe('INSUFFICIENT_DATA');
  });

  it('OV-08: unavailable spend is reported as unavailable, never zero', async () => {
    const view = await service([]).metrics({});

    expect(view.metrics.modelSpend.available).toBe(false);
    // No call in the window means no cost can be computed: the reason says
    // so, and the cost is null rather than a zero that would read as free.
    expect(view.metrics.modelSpend.reason).not.toBe('');
    expect(view.metrics.modelSpend.costMicros).toBeNull();
  });

  it('OV-09: an unreadable source is reported, not thrown', async () => {
    const unreadable: TelemetryStore = {
      read: async () => ({
        events: [],
        parseErrors: [],
        linesKept: 0,
        modifiedAt: null,
        error: { code: 'NOT_FOUND', message: 'No telemetry file exists.' },
      }),
    };
    const view = await new ObservabilityService(
      unreadable,
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog(),
    ).metrics({});

    expect(view.source.available).toBe(false);
    expect(view.source.error?.code).toBe('NOT_FOUND');
    expect(view.metrics.runCount).toBe(0);
  });

  it('OV-10: the SLO is the rolling 24 hours, not the requested range', async () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      run(`r${index}`, -60_000 - index * 1000),
    ).flat();
    const view = await service(events).metrics({
      from: at(-60 * 60 * 1000),
      to: at(0),
    });

    // The metrics are limited to the hour, the SLO is not.
    expect(view.metrics.runCount).toBe(10);
    expect(view.slo.eligible).toBe(10);
    expect(view.slo.windowStart).toBe(at(-24 * 60 * 60 * 1000));
  });
});

describe('run lookup', () => {
  it('OV-11: only the requested run is returned, exactly', async () => {
    const view = await service([
      ...run('r1', -60_000),
      ...run('r2', -60_000),
      ...run('r10', -60_000),
    ]).run('r1');

    expect(view.total).toBe(2);
    expect(view.events.every((event) => event.runId === 'r1')).toBe(true);
  });

  it('OV-12: an unknown run is an empty trace', async () => {
    const view = await service([...run('r1', -60_000)]).run('nope');

    expect(view.total).toBe(0);
    expect(view.trace.steps).toEqual([]);
    expect(view.trace.startedAt).toBeNull();
  });

  it('OV-12b: a model call contributes its tokens and cost to the run total', async () => {
    const events: MetricEvent[] = [
      {
        timestamp: at(-60_000),
        eventName: 'run.started',
        runId: 'r1',
        attributes: {},
      },
      {
        timestamp: at(-59_000),
        eventName: 'model.call.succeeded',
        runId: 'r1',
        durationMs: 500,
        attributes: {
          model: 'gemini:gemini-3.5-flash-lite',
          promptTokens: 1000,
          completionTokens: 200,
        },
      },
      {
        timestamp: at(-58_000),
        eventName: 'run.completed',
        runId: 'r1',
        durationMs: 2000,
        attributes: {},
      },
    ];
    const view = await service(events).run('r1');
    const modelStep = view.trace.steps.find(
      (step) => step.eventName === 'model.call.succeeded',
    );

    expect(modelStep).toMatchObject({
      promptTokens: 1000,
      completionTokens: 200,
      // 1000 input at $0.30/1M + 200 output at $2.50/1M.
      costMicros: 800,
    });
    expect(view.trace.usage).toMatchObject({
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      costMicros: 800,
      pricedModelCalls: 1,
      unpricedModelCalls: 0,
    });
  });

  it('OV-12c: an unpriceable model call is counted as unpriced, never as free', async () => {
    const events: MetricEvent[] = [
      {
        timestamp: at(-59_000),
        eventName: 'model.call.succeeded',
        runId: 'r1',
        durationMs: 500,
        attributes: { model: 'gemini:not-in-the-table', promptTokens: 10 },
      },
    ];
    const view = await service(events).run('r1');

    expect(view.trace.usage.costMicros).toBe(0);
    expect(view.trace.usage.unpricedModelCalls).toBe(1);
    expect(view.trace.usage.pricedModelCalls).toBe(0);
    expect(view.trace.limitations.join(' ')).toContain('could not be priced');
  });

  it('OV-13: a malformed run id is rejected', async () => {
    for (const bad of ['', 'a b', '../x', 'x'.repeat(65), 'a/b']) {
      await expect(service([]).run(bad)).rejects.toThrow(
        ProblemDetailsException,
      );
    }
  });

  it('OV-14: the response is bounded, and says it was truncated', async () => {
    const events: MetricEvent[] = [];
    const many = OBSERVABILITY_LIMITS.maxRunEvents + 5;

    for (let index = 0; index < many; index += 1) {
      events.push({
        timestamp: at(-1000),
        eventName: 'tool.call.succeeded',
        runId: 'r1',
        attributes: {},
      });
    }

    const view = await service(events).run('r1');

    expect(view.events).toHaveLength(OBSERVABILITY_LIMITS.maxRunEvents);
    expect(view.truncated).toBe(true);
    expect(view.total).toBe(many);
  });
});

describe('alert history view', () => {
  it('OV-15: an empty history has no open alert', async () => {
    const view = await service([]).alertHistory();

    expect(view.entries).toEqual([]);
    expect(view.current.open).toBeNull();
  });

  it('OV-16: evaluating a healthy stream writes nothing', async () => {
    const record = await service([...run('r1', -60_000)]).evaluateAndPersist(
      'production',
    );

    expect(record.outcome).toBe('insufficient_data');
    expect(record.transition).toBe('none');
  });
});

describe('operational health', () => {
  const lastRecord = (
    overrides: Partial<EvaluationRecord> = {},
  ): EvaluationRecord => ({
    evaluatedAt: at(-60_000),
    source: 'production',
    outcome: 'no_change',
    sloState: 'HEALTHY',
    measuredPercent: 100,
    eligible: 10,
    good: 10,
    transition: 'none',
    alertId: null,
    durationMs: 5,
    detail: null,
    ...overrides,
  });

  it('OH-01: a healthy pipeline reports no problems', async () => {
    const health = await new ObservabilityService(
      storeOf([]),
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog([lastRecord()]),
      'postgresql',
      { configured: true, intervalMinutes: 15 },
    ).health();

    expect(health.healthy).toBe(true);
    expect(health.problems).toEqual([]);
    expect(health.storage.backend).toBe('postgresql');
    expect(health.lastEvaluation?.healthy).toBe(true);
  });

  it('OH-02: unreadable telemetry is a problem, not a healthy status', async () => {
    const health = await new ObservabilityService(
      {
        read: async () => ({
          events: [],
          parseErrors: [],
          linesKept: 0,
          modifiedAt: null,
          error: { code: 'UNREADABLE', message: 'Could not read.' },
        }),
      },
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog(),
    ).health();

    expect(health.healthy).toBe(false);
    expect(health.storage.telemetry.available).toBe(false);
    expect(health.problems.join(' ')).toContain('Telemetry storage');
  });

  it('OH-03: a failed last evaluation is not reported as healthy', async () => {
    const health = await new ObservabilityService(
      storeOf([]),
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog([lastRecord({ outcome: 'failed' })]),
    ).health();

    expect(health.healthy).toBe(false);
    expect(health.lastEvaluation?.healthy).toBe(false);
  });

  it('OH-04: a stale last evaluation is not reported as healthy', async () => {
    // Two hours old, against a 15-minute interval.
    const health = await new ObservabilityService(
      storeOf([]),
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog([
        lastRecord({ evaluatedAt: at(-2 * 60 * 60 * 1000) }),
      ]),
    ).health();

    expect(health.healthy).toBe(false);
    expect(health.problems.join(' ')).toContain('No evaluation');
  });

  it('OH-05: no scheduler is a problem, and the next run is unknown', async () => {
    const health = await new ObservabilityService(
      storeOf([]),
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog(),
      'file',
      { configured: false, intervalMinutes: 15 },
    ).health();

    expect(health.healthy).toBe(false);
    expect(health.scheduler.configured).toBe(false);
    expect(health.scheduler.nextRunKnown).toBe(false);
    expect(health.scheduler.nextRunAt).toBeNull();
  });

  it('OH-06: the health view carries no path, credential or user id', async () => {
    const health = await new ObservabilityService(
      storeOf([]),
      createMemoryAlertHistoryStore(),
      () => NOW,
      freeLease,
      createMemoryEvaluationLog([lastRecord()]),
    ).health();
    const serialized = JSON.stringify(health);

    expect(serialized).not.toContain('logs');
    expect(serialized).not.toContain('.jsonl');
    expect(serialized).not.toContain('@example.com');
    expect(serialized).not.toContain('postgresql://');
  });
});
