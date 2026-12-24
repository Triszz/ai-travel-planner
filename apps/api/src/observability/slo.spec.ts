import { describe, expect, it } from 'vitest';

import { evaluateSlo, SLO } from './slo.js';
import type { MetricEvent } from './metrics.js';

const NOW = Date.parse('2026-12-20T00:00:00.000Z');

const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

function run(
  runId: string,
  options: {
    readonly startedOffsetMs?: number;
    readonly durationMs?: number;
    readonly terminal?: string;
    readonly terminals?: readonly string[];
  } = {},
): MetricEvent[] {
  const prefix = [
    {
      timestamp: at(options.startedOffsetMs ?? -60_000),
      eventName: 'run.started',
      runId,
      attributes: {},
    },
  ];
  const terminals = options.terminals ?? [options.terminal ?? 'run.completed'];
  const suffix = terminals.map((terminal) => ({
    timestamp: at((options.startedOffsetMs ?? -60_000) + 30_000),
    eventName: terminal,
    runId,
    ...(options.durationMs === undefined
      ? {}
      : { durationMs: options.durationMs }),
    attributes: {},
  }));

  return [...prefix, ...suffix];
}

const many = (
  count: number,
  build: (index: number) => MetricEvent[],
): MetricEvent[] =>
  Array.from({ length: count }, (_, index) => build(index)).flat();

describe('SLO evaluation', () => {
  it('SL-01: a healthy window is HEALTHY at or above the target', () => {
    const events = many(10, (index) =>
      run(`r${index}`, { durationMs: index < 9 ? 1000 : 5000 }),
    );
    const slo = evaluateSlo(events, NOW);

    expect(slo.state).toBe('HEALTHY');
    expect(slo.eligible).toBe(10);
    expect(slo.good).toBe(10);
    expect(slo.achievedPercent).toBe(100);
  });

  it('SL-02: a breached window is BREACHED', () => {
    // 5 of 10 good = 50%
    const events = many(10, (index) =>
      run(`r${index}`, { durationMs: index < 5 ? 1000 : 70_000 }),
    );
    const slo = evaluateSlo(events, NOW);

    expect(slo.state).toBe('BREACHED');
    expect(slo.good).toBe(5);
    expect(slo.slow).toBe(5);
    expect(slo.achievedPercent).toBe(50);
  });

  it('SL-03: exactly 90% is healthy, 89.9% is not', () => {
    const atTarget = evaluateSlo(
      many(10, (index) =>
        run(`r${index}`, { durationMs: index < 9 ? 1 : 90_000 }),
      ),
      NOW,
    );
    expect(atTarget.achievedPercent).toBe(90);
    expect(atTarget.state).toBe('HEALTHY');

    const below = evaluateSlo(
      many(10, (index) =>
        run(`r${index}`, { durationMs: index < 8 ? 1 : 90_000 }),
      ),
      NOW,
    );
    expect(below.achievedPercent).toBe(80);
    expect(below.state).toBe('BREACHED');
  });

  it('SL-04: the 60 second threshold is inclusive', () => {
    const slo = evaluateSlo(
      many(10, (index) =>
        run(`r${index}`, { durationMs: index === 0 ? SLO.thresholdMs : 1 }),
      ),
      NOW,
    );

    expect(slo.good).toBe(10);
  });

  it('SL-05: a small sample is INSUFFICIENT_DATA, not healthy', () => {
    const slo = evaluateSlo(
      many(3, (index) => run(`r${index}`, { durationMs: 1000 })),
      NOW,
    );

    expect(slo.state).toBe('INSUFFICIENT_DATA');
    expect(slo.reason).toContain('10');
    expect(slo.achievedPercent).toBe(100);
  });

  it('SL-06: an empty window is INSUFFICIENT_DATA with no percentage', () => {
    const slo = evaluateSlo([], NOW);

    expect(slo.state).toBe('INSUFFICIENT_DATA');
    expect(slo.achievedPercent).toBeNull();
    expect(slo.eligible).toBe(0);
  });

  it('SL-07: a missing duration is excluded, not counted as good', () => {
    const events = [
      ...many(10, (index) => run(`ok${index}`, { durationMs: 100 })),
      ...run('bad', { terminal: 'run.completed' }),
    ];
    const slo = evaluateSlo(events, NOW);

    expect(slo.eligible).toBe(10);
    expect(slo.exclusions.invalidDuration).toBe(1);
    expect(slo.achievedPercent).toBe(100);
  });

  it('SL-08: a duplicated run is counted once', () => {
    const base = run('r1', { durationMs: 100 });
    const slo = evaluateSlo([...base, ...base, ...base], NOW);

    expect(slo.eligible).toBe(1);
    expect(slo.good).toBe(1);
  });

  it('SL-09: an in-flight run is excluded and reported', () => {
    const events = [
      ...many(10, (index) => run(`ok${index}`, { durationMs: 100 })),
      {
        timestamp: at(-1000),
        eventName: 'run.started',
        runId: 'pending',
        attributes: {},
      },
    ];
    const slo = evaluateSlo(events, NOW);

    expect(slo.eligible).toBe(10);
    expect(slo.exclusions.inFlight).toBe(1);
  });

  it('SL-10: an incomplete or failed run counts against the SLO', () => {
    const events = many(10, (index) =>
      run(`r${index}`, {
        durationMs: 100,
        terminal: index < 5 ? 'run.completed' : 'run.incomplete',
      }),
    );
    const slo = evaluateSlo(events, NOW);

    expect(slo.failed).toBe(5);
    expect(slo.state).toBe('BREACHED');
  });

  it('SL-11: a run stopped by a limit is not good, even when fast', () => {
    const slo = evaluateSlo(
      many(10, (index) =>
        run(`r${index}`, {
          durationMs: 10,
          terminal: index === 0 ? 'run.stopped_by_limit' : 'run.completed',
        }),
      ),
      NOW,
    );

    expect(slo.good).toBe(9);
    expect(slo.failed).toBe(1);
  });

  it('SL-12: the rolling window excludes older runs at its boundary', () => {
    const inside = run('inside', {
      startedOffsetMs: -SLO.windowMs + 1000,
      durationMs: 100,
    });
    const outside = run('outside', {
      startedOffsetMs: -SLO.windowMs - 1000,
      durationMs: 100,
    });
    const slo = evaluateSlo([...inside, ...outside], NOW);

    expect(slo.eligible).toBe(1);
    expect(slo.windowStart).toBe('2026-12-19T00:00:00.000Z');
    expect(slo.windowEnd).toBe('2026-12-20T00:00:00.000Z');
  });

  it('SL-13: contradictory terminal events are excluded as ambiguous', () => {
    const slo = evaluateSlo(
      run('r1', {
        durationMs: 100,
        terminals: ['run.completed', 'run.failed'],
      }),
      NOW,
    );

    expect(slo.eligible).toBe(0);
    expect(slo.exclusions.ambiguous).toBe(1);
  });

  it('SL-14: the percentage is truncated to one decimal, not rounded up', () => {
    // 2 of 3 = 66.66... -> 66.6
    const slo = evaluateSlo(
      many(3, (index) =>
        run(`r${index}`, { durationMs: index < 2 ? 1 : 90_000 }),
      ),
      NOW,
    );

    expect(slo.achievedPercent).toBe(66.6);
  });

  it('SL-15: the duration is the event field, not the timestamp gap', () => {
    // The terminal timestamp is 30s after the start, but the recorded
    // duration says 61s: the recorded duration is authoritative.
    const slo = evaluateSlo(
      many(10, (index) =>
        run(`r${index}`, { durationMs: index === 0 ? 61_000 : 1 }),
      ),
      NOW,
    );

    expect(slo.slow).toBe(1);
  });
});
