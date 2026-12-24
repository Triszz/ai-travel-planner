import { describe, expect, it } from 'vitest';

import { buildTelemetryEvent, type TelemetryEvent } from './event.js';
import { measureRequestLifecycle } from './request-lifecycle.js';

/**
 * Measurement correctness for the Agent-vs-Manual comparison.
 *
 * Every case here is about refusing to produce a number that is not in the
 * events: a missing event is reported, never zero, and two requests are never
 * paired because they happen to be close in time.
 */

const T0 = Date.parse('2026-12-20T06:00:00.000Z');

function at(offsetMs: number): string {
  return new Date(T0 + offsetMs).toISOString();
}

function opened(
  requestId: string,
  mode: 'agent' | 'manual',
  offsetMs = 0,
): TelemetryEvent {
  const event = buildTelemetryEvent(
    'request.opened',
    { requestId, mode },
    at(offsetMs),
  );

  if (event === null) {
    throw new Error('the open event was rejected');
  }

  return event;
}

function saved(
  requestId: string,
  mode: 'agent' | 'manual',
  offsetMs: number,
  planId = 'plan-1',
): TelemetryEvent {
  const event = buildTelemetryEvent(
    'plan.saved',
    { requestId, mode, planId },
    at(offsetMs),
  );

  if (event === null) {
    throw new Error('the save event was rejected');
  }

  return event;
}

describe('request lifecycle measurement', () => {
  it('RL-01: the duration is the difference of the two event timestamps', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'agent', 0),
      saved('req-1', 'agent', 42_000),
    ]);

    expect(report.measurements).toHaveLength(1);
    expect(report.measurements[0]).toMatchObject({
      requestId: 'req-1',
      mode: 'agent',
      planId: 'plan-1',
      durationMs: 42_000,
    });
    expect(report.excluded).toEqual([]);
  });

  it('RL-02: the order of events in the stream does not matter', () => {
    const report = measureRequestLifecycle([
      saved('req-1', 'manual', 5_000),
      opened('req-1', 'manual', 0),
    ]);

    expect(report.measurements[0]?.durationMs).toBe(5_000);
  });

  it('RL-03: a missing open is flagged, never converted to zero', () => {
    const report = measureRequestLifecycle([saved('req-1', 'agent', 1_000)]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-1', issues: ['MISSING_OPEN'] },
    ]);
    // No median is invented from nothing.
    expect(
      report.byMode.find((entry) => entry.mode === 'agent')?.medianMs,
    ).toBeNull();
  });

  it('RL-04: an unsaved request is excluded from completion times', () => {
    const report = measureRequestLifecycle([
      opened('abandoned', 'manual'),
      opened('done', 'manual'),
      saved('done', 'manual', 2_000),
    ]);

    expect(report.measurements.map((entry) => entry.requestId)).toEqual([
      'done',
    ]);
    expect(report.excluded).toEqual([
      { requestId: 'abandoned', issues: ['MISSING_SAVE'] },
    ]);
  });

  it('RL-05: duplicate events are reported, not averaged', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'agent', 0),
      opened('req-1', 'agent', 500),
      saved('req-1', 'agent', 1_000),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-1', issues: ['DUPLICATE_EVENT'] },
    ]);
  });

  it('RL-06: a duplicated Save cannot inflate the completion count', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'agent', 0),
      saved('req-1', 'agent', 1_000),
      saved('req-1', 'agent', 1_000),
    ]);

    expect(report.measurements).toHaveLength(0);
    expect(report.excluded[0]?.issues).toContain('DUPLICATE_EVENT');
  });

  it('RL-07: a mode mismatch is flagged and counted in neither mode', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'manual', 0),
      saved('req-1', 'agent', 3_000),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-1', issues: ['MODE_MISMATCH'] },
    ]);
    expect(report.byMode.every((entry) => entry.measured === 0)).toBe(true);
  });

  it('RL-08: a negative or zero duration is rejected', () => {
    const report = measureRequestLifecycle([
      opened('reversed', 'agent', 5_000),
      saved('reversed', 'agent', 1_000),
      opened('same', 'agent', 0),
      saved('same', 'agent', 0),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded.map((entry) => entry.issues)).toEqual([
      ['NEGATIVE_DURATION'],
      ['NEGATIVE_DURATION'],
    ]);
  });

  it('RL-09: events of different requests are never paired', () => {
    const report = measureRequestLifecycle([
      opened('req-a', 'agent', 0),
      saved('req-b', 'agent', 1_000),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-a', issues: ['MISSING_SAVE'] },
      { requestId: 'req-b', issues: ['MISSING_OPEN'] },
    ]);
  });

  it('RL-10: the modes are summarised separately, never pooled', () => {
    const report = measureRequestLifecycle([
      opened('a1', 'agent', 0),
      saved('a1', 'agent', 60_000),
      opened('a2', 'agent', 0),
      saved('a2', 'agent', 40_000),
      opened('m1', 'manual', 0),
      saved('m1', 'manual', 200_000),
    ]);

    const agent = report.byMode.find((entry) => entry.mode === 'agent');
    const manual = report.byMode.find((entry) => entry.mode === 'manual');

    expect(agent).toMatchObject({
      measured: 2,
      medianMs: 50_000,
      minMs: 40_000,
      maxMs: 60_000,
    });
    expect(manual).toMatchObject({ measured: 1, medianMs: 200_000 });
    // The headline ratio is median over median: 50 000 / 200 000.
    expect(report.agentOverManualMedian).toBe(0.25);
  });

  it('RL-11: the ratio is null unless both modes have a median', () => {
    const onlyAgent = measureRequestLifecycle([
      opened('a1', 'agent', 0),
      saved('a1', 'agent', 1_000),
    ]);

    expect(onlyAgent.agentOverManualMedian).toBeNull();
  });

  it('RL-12: an invalid timestamp is reported, not parsed loosely', () => {
    const broken: TelemetryEvent = {
      ...opened('req-1', 'agent', 0),
      timestamp: '2026-12-20T13:00:00+07:00',
    };

    const report = measureRequestLifecycle([
      broken,
      saved('req-1', 'agent', 1_000),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded[0]?.issues).toEqual(['INVALID_TIMESTAMP']);
  });

  it('RL-13: non-lifecycle events are ignored', () => {
    const span = buildTelemetryEvent(
      'run.completed',
      { runId: 'run-1', requestId: 'run-1', durationMs: 10 },
      at(0),
    );

    const report = measureRequestLifecycle([
      span!,
      opened('req-1', 'agent', 0),
      saved('req-1', 'agent', 1_000),
    ]);

    // The run span shares the stream but is not a request boundary.
    expect(report.measurements).toHaveLength(1);
    expect(report.measurements[0]?.durationMs).toBe(1_000);
  });

  it('RL-14: an empty stream measures nothing instead of zero', () => {
    const report = measureRequestLifecycle([]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([]);
    expect(report.byMode.map((entry) => entry.medianMs)).toEqual([null, null]);
    expect(report.agentOverManualMedian).toBeNull();
  });

  it('RL-15: the input is not mutated', () => {
    const events = [opened('req-1', 'agent', 0), saved('req-1', 'agent', 10)];
    const snapshot = JSON.stringify(events);

    measureRequestLifecycle(events);

    expect(JSON.stringify(events)).toBe(snapshot);
  });

  it('RL-16: a duplicated open excludes the request instead of picking one', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'agent', 0),
      // A second open for the same id: a double render or a retried call.
      opened('req-1', 'agent', 500),
      saved('req-1', 'agent', 10_000),
    ]);

    // No measurement: the true start is ambiguous, and choosing the earlier
    // one would silently inflate the duration.
    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-1', issues: ['DUPLICATE_EVENT'] },
    ]);
    expect(report.byMode.map((entry) => entry.measured)).toEqual([0, 0]);
  });

  it('RL-17: an event without a request id is reported, not bucketed as undefined', () => {
    // A hand-written or corrupted line, as a legacy file could contain: the
    // builder refuses to write one, so it is surfaced under a visible id.
    const legacy: TelemetryEvent = {
      ...opened('req-legacy', 'manual', 0),
      requestId: undefined,
    };

    const report = measureRequestLifecycle([legacy]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: '<missing-request-id>', issues: ['MISSING_SAVE'] },
    ]);
  });

  it('RL-18: a request and a Save of the same id but different modes is never counted', () => {
    const report = measureRequestLifecycle([
      opened('req-1', 'manual', 0),
      saved('req-1', 'agent', 1_000),
    ]);

    expect(report.measurements).toEqual([]);
    expect(report.excluded).toEqual([
      { requestId: 'req-1', issues: ['MODE_MISMATCH'] },
    ]);
  });
});
