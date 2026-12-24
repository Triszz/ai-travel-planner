import { describe, expect, it } from 'vitest';

import { aggregateMetrics, percentile, type MetricEvent } from './metrics.js';
import { PRICING_TABLE_VERSION } from './pricing.js';

const T = (hour: number, minute = 0): string =>
  `2026-12-19T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

function event(
  eventName: string,
  options: {
    readonly runId?: string;
    readonly timestamp?: string;
    readonly durationMs?: number;
    readonly attributes?: Record<string, string | number | boolean | null>;
  } = {},
): MetricEvent {
  return {
    timestamp: options.timestamp ?? T(10),
    eventName,
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.durationMs === undefined
      ? {}
      : { durationMs: options.durationMs }),
    attributes: options.attributes ?? {},
  };
}

const started = (runId: string, timestamp = T(10)): MetricEvent =>
  event('run.started', { runId, timestamp });

const completed = (runId: string, durationMs = 1000): MetricEvent =>
  event('run.completed', { runId, durationMs });

const toolDone = (
  runId: string,
  argumentStructure: string,
  outputStructure: string,
): MetricEvent =>
  event('tool.call.succeeded', {
    runId,
    attributes: {
      tool: 'search_places',
      argumentStructure,
      outputStructure,
    },
  });

const codes = (snapshot: ReturnType<typeof aggregateMetrics>): string[] =>
  snapshot.dataQuality.issues.map((issue) => issue.code);

describe('percentiles', () => {
  it('PM-01: an empty sample has no percentile, never zero', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([], 0.9)).toBeNull();
  });

  it('PM-02: one value is its own p50 and p90', () => {
    expect(percentile([42], 0.5)).toBe(42);
    expect(percentile([42], 0.9)).toBe(42);
  });

  it('PM-03: an odd sample uses nearest rank', () => {
    const values = [10, 20, 30, 40, 50];

    // p50 -> ceil(0.5*5)=3 -> 30; p90 -> ceil(4.5)=5 -> 50
    expect(percentile(values, 0.5)).toBe(30);
    expect(percentile(values, 0.9)).toBe(50);
  });

  it('PM-04: an even sample uses nearest rank, not an average', () => {
    const values = [10, 20, 30, 40];

    // p50 -> ceil(2)=2 -> 20 (never the 25 an interpolation would give)
    expect(percentile(values, 0.5)).toBe(20);
    // p90 -> ceil(3.6)=4 -> 40
    expect(percentile(values, 0.9)).toBe(40);
  });

  it('PM-05: the input is not mutated and order does not matter', () => {
    const values = [30, 10, 20];
    const copy = [...values];

    expect(percentile(values, 0.5)).toBe(20);
    expect(values).toEqual(copy);
    expect(percentile([20, 30, 10], 0.5)).toBe(20);
  });

  it('PM-06: an out-of-range quantile has no answer', () => {
    expect(percentile([1, 2], 0)).toBeNull();
    expect(percentile([1, 2], 1.5)).toBeNull();
  });
});

describe('plans per hour', () => {
  it('M-01: runs are bucketed by their start hour in UTC', () => {
    const snapshot = aggregateMetrics([
      started('r1', T(9, 5)),
      started('r2', T(9, 55)),
      started('r3', T(11, 1)),
    ]);

    expect(snapshot.runCount).toBe(3);
    expect(snapshot.plansPerHour).toEqual([
      { hourUtc: '2026-12-19T09', plans: 2 },
      { hourUtc: '2026-12-19T11', plans: 1 },
    ]);
  });

  it('M-02: spans and terminal events are not counted as plans', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      toolDone('r1', 'valid', 'valid'),
      completed('r1'),
    ]);

    expect(snapshot.runCount).toBe(1);
    expect(snapshot.plansPerHour).toEqual([
      { hourUtc: '2026-12-19T10', plans: 1 },
    ]);
  });

  it('M-03: a duplicated start event counts the run once', () => {
    const snapshot = aggregateMetrics([started('r1'), started('r1')]);

    expect(snapshot.runCount).toBe(1);
    expect(snapshot.plansPerHour[0]?.plans).toBe(1);
    expect(codes(snapshot)).toContain('DUPLICATE_RUN_START');
  });

  it('M-04: a run without a start event is not a plan', () => {
    const snapshot = aggregateMetrics([completed('r9')]);

    expect(snapshot.runCount).toBe(0);
    expect(snapshot.plansPerHour).toEqual([]);
    expect(codes(snapshot)).toContain('ORPHAN_RUN_EVENT');
  });

  it('M-05: out-of-order events give the same buckets', () => {
    const inOrder = [started('r1', T(9)), started('r2', T(10))];
    const reversed = [started('r2', T(10)), started('r1', T(9))];

    expect(aggregateMetrics(reversed).plansPerHour).toEqual(
      aggregateMetrics(inOrder).plansPerHour,
    );
  });

  it('M-06: every status is counted, and an unknown one is not invented', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1'),
      started('r2'),
      event('run.failed', { runId: 'r2', durationMs: 5 }),
      started('r3'),
      event('run.incomplete', { runId: 'r3', durationMs: 7 }),
      started('r4'),
      event('run.timed_out', { runId: 'r4', durationMs: 90000 }),
      started('r5'),
      event('run.stopped_by_limit', {
        runId: 'r5',
        durationMs: 9,
        attributes: { limit: 'TOOL_CALLS' },
      }),
      started('r6'),
    ]);

    expect(snapshot.runStatuses).toEqual({
      completed: 1,
      incomplete: 1,
      failed: 1,
      timedOut: 1,
      stoppedByLimit: 1,
      unknown: 1,
    });
    // r6 has no terminal event, which is reported, not assumed.
    expect(codes(snapshot)).toContain('MISSING_TERMINAL_EVENT');
  });
});

describe('plan duration', () => {
  it('M-07: p50 and p90 over one run each', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1', 100),
      started('r2'),
      completed('r2', 200),
      started('r3'),
      completed('r3', 300),
    ]);

    expect(snapshot.planDurationMs.samples).toBe(3);
    expect(snapshot.planDurationMs.p50).toBe(200);
    expect(snapshot.planDurationMs.p90).toBe(300);
  });

  it('M-08: each run contributes its duration once, whatever its spans', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      toolDone('r1', 'valid', 'valid'),
      toolDone('r1', 'valid', 'valid'),
      completed('r1', 500),
    ]);

    expect(snapshot.planDurationMs.samples).toBe(1);
    expect(snapshot.planDurationMs.p50).toBe(500);
  });

  it('M-09: only successful runs are in the successful summary', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1', 100),
      started('r2'),
      event('run.failed', { runId: 'r2', durationMs: 900 }),
    ]);

    expect(snapshot.planDurationMs.samples).toBe(2);
    expect(snapshot.successfulPlanDurationMs.samples).toBe(1);
    expect(snapshot.successfulPlanDurationMs.p50).toBe(100);
  });

  it('M-10: an invalid or negative duration is excluded and reported', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1', -5),
      started('r2'),
      event('run.completed', { runId: 'r2' }),
      started('r3'),
      completed('r3', 10),
    ]);

    expect(snapshot.planDurationMs.samples).toBe(1);
    expect(snapshot.planDurationMs.p50).toBe(10);
    expect(codes(snapshot)).toContain('INVALID_DURATION');
  });

  it('M-11: a run with two terminal events is excluded from durations', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1', 100),
      event('run.failed', { runId: 'r1', durationMs: 200 }),
    ]);

    expect(snapshot.planDurationMs.samples).toBe(0);
    expect(snapshot.planDurationMs.p50).toBeNull();
    expect(codes(snapshot)).toContain('MULTIPLE_TERMINAL_EVENTS');
  });

  it('M-12: no events means no duration, not zero', () => {
    const snapshot = aggregateMetrics([]);

    expect(snapshot.planDurationMs).toEqual({
      samples: 0,
      p50: null,
      p90: null,
    });
  });
});

describe('tool structure rate', () => {
  it('M-13: valid requires both verdicts to be valid', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      toolDone('r1', 'valid', 'valid'),
      toolDone('r1', 'valid', 'invalid'),
      toolDone('r1', 'invalid', 'valid'),
      toolDone('r1', 'invalid', 'invalid'),
    ]);

    expect(snapshot.toolStructure.total).toBe(4);
    expect(snapshot.toolStructure.valid).toBe(1);
    expect(snapshot.toolStructure.invalid).toBe(3);
    expect(snapshot.toolStructure.rate).toBe(0.25);
    expect(snapshot.toolStructure.argumentValid).toBe(2);
    expect(snapshot.toolStructure.outputValid).toBe(2);
  });

  it('M-14: a missing verdict is unknown, never valid', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('tool.call.failed', {
        runId: 'r1',
        attributes: { tool: 'get_weather' },
      }),
    ]);

    expect(snapshot.toolStructure.total).toBe(1);
    expect(snapshot.toolStructure.valid).toBe(0);
    expect(snapshot.toolStructure.unknown).toBe(1);
    expect(snapshot.toolStructure.rate).toBe(0);
  });

  it('M-15: a started span without a completion is reported apart, never as valid', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('tool.call.started', {
        runId: 'r1',
        attributes: { tool: 'get_weather' },
      }),
      // Two dispatches started, only one reported a verdict.
      event('tool.call.started', {
        runId: 'r1',
        attributes: { tool: 'search_places' },
      }),
      toolDone('r1', 'valid', 'valid'),
    ]);

    expect(snapshot.toolStructure.total).toBe(1);
    expect(snapshot.toolStructure.valid).toBe(1);
    expect(snapshot.toolStructure.unknown).toBe(0);
    // Not pair-able without a span id, so it is reported, not guessed.
    expect(snapshot.toolStructure.startedWithoutCompletion).toBe(1);
    expect(snapshot.toolStructure.rate).toBe(1);
  });

  it('M-16: a tool that failed still counts in the denominator', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('tool.call.failed', {
        runId: 'r1',
        attributes: {
          tool: 'search_places',
          argumentStructure: 'invalid',
          outputStructure: 'valid',
        },
      }),
    ]);

    expect(snapshot.toolStructure.total).toBe(1);
    expect(snapshot.toolStructure.valid).toBe(0);
  });

  it('M-17: no tool calls means no rate, not 100%', () => {
    expect(aggregateMetrics([started('r1')]).toolStructure.rate).toBeNull();
  });
});

describe('repair rounds', () => {
  it('M-18: rounds are distinct per run and averaged over eligible runs', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('repair.round.started', {
        runId: 'r1',
        attributes: { repairRound: 1 },
      }),
      event('repair.round.started', {
        runId: 'r1',
        attributes: { repairRound: 2 },
      }),
      completed('r1'),
      started('r2'),
      event('repair.round.started', {
        runId: 'r2',
        attributes: { repairRound: 1 },
      }),
      completed('r2'),
      started('r3'),
      completed('r3'),
    ]);

    expect(snapshot.repairs.total).toBe(3);
    expect(snapshot.repairs.runsWithRepair).toBe(2);
    expect(snapshot.repairs.eligibleRuns).toBe(3);
    expect(snapshot.repairs.averagePerEligibleRun).toBe(1);
  });

  it('M-19: a repeated round event is not a second round', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('repair.round.started', {
        runId: 'r1',
        attributes: { repairRound: 1 },
      }),
      event('repair.round.started', {
        runId: 'r1',
        attributes: { repairRound: 1 },
      }),
      completed('r1'),
    ]);

    expect(snapshot.repairs.total).toBe(1);
  });

  it('M-20: exhaustion is counted per run', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('repair.exhausted', {
        runId: 'r1',
        attributes: { repairRound: 2, ruleCodes: 'CLOSED', violationCount: 1 },
      }),
      event('run.stopped_by_limit', {
        runId: 'r1',
        durationMs: 10,
        attributes: { limit: 'REPAIR_ROUNDS' },
      }),
    ]);

    expect(snapshot.repairs.exhaustedRuns).toBe(1);
  });

  it('M-21: no eligible run means no average, not zero', () => {
    expect(aggregateMetrics([]).repairs.averagePerEligibleRun).toBeNull();
  });
});

describe('validator violations', () => {
  it('M-22: rejected runs are counted apart from violation codes', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('validator.rejected', {
        runId: 'r1',
        attributes: { ruleCodes: 'CLOSED,OVER_CAP', violationCount: 2 },
      }),
      event('validator.rejected', {
        runId: 'r1',
        attributes: { ruleCodes: 'CLOSED', violationCount: 1 },
      }),
      started('r2'),
      event('validator.passed', {
        runId: 'r2',
        attributes: { violationCount: 0 },
      }),
    ]);

    expect(snapshot.validator.rejectedExecutions).toBe(2);
    expect(snapshot.validator.rejectedRuns).toBe(1);
    expect(snapshot.validator.violationInstances).toBe(3);
    // CLOSED is counted once for r1 even though it was rejected twice.
    expect(snapshot.validator.byCode).toEqual({ CLOSED: 1, OVER_CAP: 1 });
  });

  it('M-23: a duplicate serialized rejection does not double a code', () => {
    const rejection = event('validator.rejected', {
      runId: 'r1',
      attributes: { ruleCodes: 'RAIN', violationCount: 1 },
    });
    const snapshot = aggregateMetrics([
      started('r1'),
      rejection,
      rejection,
      rejection,
    ]);

    expect(snapshot.validator.rejectedExecutions).toBe(3);
    expect(snapshot.validator.byCode).toEqual({ RAIN: 1 });
  });

  it('M-24: a passed validator is not a block', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('validator.passed', {
        runId: 'r1',
        attributes: { violationCount: 0 },
      }),
    ]);

    expect(snapshot.validator.rejectedExecutions).toBe(0);
    expect(snapshot.validator.passedExecutions).toBe(1);
    expect(snapshot.validator.byCode).toEqual({});
  });
});

describe('limit stops', () => {
  it('M-25: each specific limit is counted separately', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('run.stopped_by_limit', {
        runId: 'r1',
        durationMs: 1,
        attributes: { limit: 'TOOL_CALLS' },
      }),
      started('r2'),
      event('run.stopped_by_limit', {
        runId: 'r2',
        durationMs: 1,
        attributes: { limit: 'REPAIR_ROUNDS' },
      }),
      started('r3'),
      event('run.timed_out', { runId: 'r3', durationMs: 90000 }),
    ]);

    expect(snapshot.limits.total).toBe(3);
    expect(snapshot.limits.byLimit).toEqual({
      REPAIR_ROUNDS: 1,
      TIMEOUT: 1,
      TOOL_CALLS: 1,
    });
  });

  it('M-26: a stop with no limit attribute is not silently dropped', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('run.stopped_by_limit', { runId: 'r1', durationMs: 1 }),
    ]);

    expect(snapshot.limits.byLimit).toEqual({ UNSPECIFIED: 1 });
  });
});

describe('model calls', () => {
  it('M-27: successes, errors and timeouts are counted apart', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: { model: 'gemini:fake' },
      }),
      event('model.call.failed', {
        runId: 'r1',
        attributes: { model: 'gemini:fake' },
      }),
      event('model.call.timed_out', {
        runId: 'r1',
        attributes: { model: 'gemini:fake' },
      }),
    ]);

    expect(snapshot.modelCalls).toMatchObject({
      total: 3,
      succeeded: 1,
      failed: 1,
      timedOut: 1,
    });
  });

  it('M-28: a run failure is not a model error', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('run.failed', { runId: 'r1', durationMs: 5 }),
    ]);

    expect(snapshot.modelCalls.failed).toBe(0);
    expect(snapshot.modelCalls.total).toBe(0);
  });

  it('M-29: token totals are summed only from reported values', () => {
    const withTokens = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: {
          model: 'gemini:fake',
          promptTokens: 10,
          completionTokens: 4,
          totalTokens: 14,
        },
      }),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: { model: 'gemini:fake', promptTokens: 5, totalTokens: 5 },
      }),
    ]);

    expect(withTokens.modelCalls.promptTokens).toBe(15);
    expect(withTokens.modelCalls.completionTokens).toBe(4);
    expect(withTokens.modelCalls.totalTokens).toBe(19);

    const without = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: { model: 'gemini:fake' },
      }),
    ]);

    // Nothing reported means null, never 0.
    expect(without.modelCalls.promptTokens).toBeNull();
    expect(without.modelCalls.totalTokens).toBeNull();
  });

  it('M-30: with no model call there is no spend, and never a zero cost', () => {
    const snapshot = aggregateMetrics([started('r1')]);

    expect(snapshot.modelSpend.available).toBe(false);
    expect(snapshot.modelSpend.costMicros).toBeNull();
    expect(snapshot.modelSpend.reason).toContain('No model call');
    expect(snapshot.modelSpend.tableVersion).toBe(PRICING_TABLE_VERSION);
  });

  it('M-31: a priced call reports its cost, per model', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: {
          model: 'gemini:gemini-3.5-flash-lite',
          promptTokens: 1000,
          completionTokens: 200,
          totalTokens: 1200,
        },
      }),
    ]);

    // 1000 prompt at $0.30/M = 300 micros; 200 completion at $2.50/M = 500.
    expect(snapshot.modelSpend).toMatchObject({
      available: true,
      costMicros: 800,
      currency: 'USD',
      pricedCalls: 1,
      unpricedCalls: 0,
      unknownModels: [],
    });
    expect(snapshot.modelSpend.byModel[0]).toMatchObject({
      model: 'gemini:gemini-3.5-flash-lite',
      calls: 1,
      costMicros: 800,
    });
  });

  it('M-32: an unlisted model is never priced as a listed one', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: {
          model: 'gemini:gemini-experimental',
          promptTokens: 1000,
          completionTokens: 200,
        },
      }),
    ]);

    expect(snapshot.modelSpend.available).toBe(false);
    expect(snapshot.modelSpend.costMicros).toBeNull();
    expect(snapshot.modelSpend.unknownModels).toEqual([
      'gemini:gemini-experimental',
    ]);
    expect(snapshot.modelSpend.reason).toContain('No price is listed');
  });

  it('M-33: a call without a token split is unpriced, not zero', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: {
          model: 'gemini:gemini-3.5-flash-lite',
          totalTokens: 1200,
        },
      }),
    ]);

    expect(snapshot.modelSpend.pricedCalls).toBe(0);
    expect(snapshot.modelSpend.unpricedCalls).toBe(1);
    expect(snapshot.modelSpend.costMicros).toBeNull();
  });

  it('M-34: several calls sum exactly, with no double count', () => {
    const call = (prompt: number, completion: number) =>
      event('model.call.succeeded', {
        runId: 'r1',
        attributes: {
          model: 'gemini:gemini-3.5-flash-lite',
          promptTokens: prompt,
          completionTokens: completion,
        },
      });
    const snapshot = aggregateMetrics([
      started('r1'),
      call(1000, 200),
      call(1000, 200),
    ]);

    expect(snapshot.modelSpend.costMicros).toBe(1600);
    expect(snapshot.modelSpend.pricedCalls).toBe(2);
    expect(snapshot.modelSpend.byModel[0]?.calls).toBe(2);
    // The token totals and the spend come from the same events.
    expect(snapshot.modelCalls.promptTokens).toBe(2000);
    expect(snapshot.modelCalls.completionTokens).toBe(400);
  });
});

describe('data quality', () => {
  it('DQ-01: an empty stream is complete and gives no fake numbers', () => {
    const snapshot = aggregateMetrics([]);

    expect(snapshot.eventCount).toBe(0);
    expect(snapshot.runCount).toBe(0);
    expect(snapshot.dataQuality.complete).toBe(true);
    expect(snapshot.toolStructure.rate).toBeNull();
    expect(snapshot.planDurationMs.p90).toBeNull();
  });

  it('DQ-02: an unknown event name is reported, not counted', () => {
    const snapshot = aggregateMetrics([event('run.exploded', { runId: 'r1' })]);

    expect(codes(snapshot)).toContain('UNKNOWN_EVENT_NAME');
    expect(snapshot.limits.total).toBe(0);
    expect(snapshot.runCount).toBe(0);
  });

  it('DQ-03: a missing run id is reported', () => {
    const snapshot = aggregateMetrics([event('run.started')]);

    expect(codes(snapshot)).toContain('MISSING_RUN_ID');
    expect(snapshot.runCount).toBe(0);
  });

  it('DQ-04: a missing or invalid timestamp is reported', () => {
    const missing = aggregateMetrics([
      event('run.started', { runId: 'r1', timestamp: '' }),
    ]);
    const invalid = aggregateMetrics([
      event('run.started', { runId: 'r1', timestamp: '2026-12-19 10:00' }),
    ]);

    expect(codes(missing)).toContain('MISSING_TIMESTAMP');
    expect(codes(invalid)).toContain('INVALID_TIMESTAMP');
    // Without a valid start time the run is not bucketed.
    expect(missing.plansPerHour).toEqual([]);
    expect(invalid.plansPerHour).toEqual([]);
  });

  it('DQ-05: a local-time timestamp is not accepted as UTC', () => {
    const snapshot = aggregateMetrics([
      event('run.started', {
        runId: 'r1',
        timestamp: '2026-12-19T10:00:00+07:00',
      }),
    ]);

    expect(codes(snapshot)).toContain('INVALID_TIMESTAMP');
    expect(snapshot.plansPerHour).toEqual([]);
  });

  it('DQ-06: several terminal events are reported', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      completed('r1'),
      event('run.timed_out', { runId: 'r1', durationMs: 90000 }),
    ]);

    expect(codes(snapshot)).toContain('MULTIPLE_TERMINAL_EVENTS');
    expect(snapshot.runStatuses.unknown).toBe(1);
  });

  it('DQ-07: issues are sorted and counted for an operator', () => {
    const snapshot = aggregateMetrics([
      event('run.started', { runId: 'r1', timestamp: 'bad' }),
      event('run.started', { runId: 'r2', timestamp: 'bad' }),
      event('nope', { runId: 'r2' }),
    ]);

    const issueCodes = snapshot.dataQuality.issues.map((issue) => issue.code);

    expect(issueCodes).toEqual([...issueCodes].sort());
    expect(
      snapshot.dataQuality.issues.find(
        (issue) => issue.code === 'INVALID_TIMESTAMP',
      )?.count,
    ).toBe(2);
  });

  it('DQ-08: mixed valid and invalid events keep the valid ones', () => {
    const snapshot = aggregateMetrics([
      started('r1'),
      event('unknown.thing', { runId: 'r1' }),
      completed('r1', 10),
    ]);

    expect(snapshot.runCount).toBe(1);
    expect(snapshot.planDurationMs.p50).toBe(10);
    expect(snapshot.dataQuality.complete).toBe(false);
  });

  it('DQ-09: one bad event never stops the aggregation', () => {
    const events = [
      started('r1'),
      { eventName: 'tool.call.succeeded', attributes: {} } as MetricEvent,
      completed('r1', 10),
    ];

    expect(() => aggregateMetrics(events)).not.toThrow();
  });

  it('DQ-10: the input events are not mutated', () => {
    const events = [started('r1'), completed('r1')];
    const before = JSON.stringify(events);

    aggregateMetrics(events);

    expect(JSON.stringify(events)).toBe(before);
  });

  it('DQ-11: the output is deterministic', () => {
    const events = [started('r2', T(11)), started('r1', T(9)), completed('r1')];

    expect(JSON.stringify(aggregateMetrics(events))).toBe(
      JSON.stringify(aggregateMetrics(events)),
    );
  });
});

describe('privacy', () => {
  it('PV-01: the snapshot never echoes prompts, tool payloads or credentials', () => {
    const FAKE_KEY = ['AIza', 'FAKEfakeFAKEfake'].join('');
    const snapshot = aggregateMetrics([
      started('r1'),
      toolDone('r1', 'valid', 'invalid'),
      event('validator.rejected', {
        runId: 'r1',
        attributes: { ruleCodes: 'CLOSED', violationCount: 1 },
      }),
      completed('r1'),
    ]);
    const serialized = JSON.stringify(snapshot);

    // The event stream itself carries no such data, and the snapshot only
    // carries counts, codes and numbers.
    expect(serialized).not.toContain(FAKE_KEY);
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('@');
    // No user text: the only strings are the metric names, the rule codes and
    // the fixed unavailable reason.
    expect(serialized).not.toContain('selectedItems');
    expect(serialized).not.toContain('my email');
    // No run id is copied into the snapshot either.
    expect(serialized).not.toContain('r1');
  });

  it('PV-02: a hostile attribute value cannot reach the snapshot', () => {
    const snapshot = aggregateMetrics([
      event('validator.rejected', {
        runId: 'r1',
        attributes: {
          ruleCodes: 'CLOSED',
          violationCount: 1,
          prompt: 'my email is someone@example.test',
        },
      }),
    ]);
    const serialized = JSON.stringify(snapshot);

    expect(serialized).not.toContain('someone@example.test');
    expect(snapshot.validator.byCode).toEqual({ CLOSED: 1 });
  });
});
