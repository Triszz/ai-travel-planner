import { describe, expect, it } from 'vitest';

import { parseTelemetryJsonl } from './metrics-reader.js';
import { aggregateMetrics } from './metrics.js';

const line = (value: unknown): string => JSON.stringify(value);

const started = {
  timestamp: '2026-12-19T10:00:00.000Z',
  eventName: 'run.started',
  runId: 'r1',
  attributes: {},
};

describe('JSONL ingestion', () => {
  it('RD-01: one event per line is read in order', () => {
    const parsed = parseTelemetryJsonl(
      [
        line(started),
        line({ ...started, eventName: 'run.completed', durationMs: 5 }),
      ].join('\n'),
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.events.map((event) => event.eventName)).toEqual([
      'run.started',
      'run.completed',
    ]);
    expect(parsed.events[1]?.durationMs).toBe(5);
  });

  it('RD-02: a malformed line is reported by number and the rest is kept', () => {
    const parsed = parseTelemetryJsonl(
      [line(started), '{ not json', line({ ...started, runId: 'r2' })].join(
        '\n',
      ),
    );

    expect(parsed.events).toHaveLength(2);
    expect(parsed.errors).toEqual([{ line: 2, reason: 'NOT_JSON' }]);
  });

  it('RD-03: a parse error never echoes the raw payload', () => {
    const secret = 'AIzaFAKEfakeFAKEfake';
    const parsed = parseTelemetryJsonl(`{"apiKey": "${secret}", broken`);

    expect(parsed.errors).toEqual([{ line: 1, reason: 'NOT_JSON' }]);
    expect(JSON.stringify(parsed.errors)).not.toContain(secret);
    expect(JSON.stringify(parsed.errors)).not.toContain('apiKey');
  });

  it('RD-04: a non-object line and a shapeless object are reported apart', () => {
    const parsed = parseTelemetryJsonl(
      ['[1,2]', line({ hello: 'world' }), '42'].join('\n'),
    );

    expect(parsed.errors).toEqual([
      { line: 1, reason: 'NOT_AN_OBJECT' },
      { line: 2, reason: 'INVALID_EVENT_SHAPE' },
      { line: 3, reason: 'NOT_AN_OBJECT' },
    ]);
  });

  it('RD-05: an empty line inside the file is reported, a trailing newline is not', () => {
    const parsed = parseTelemetryJsonl(
      `${line(started)}\n\n${line(started)}\n`,
    );

    expect(parsed.lineCount).toBe(3);
    expect(parsed.errors).toEqual([{ line: 2, reason: 'EMPTY_LINE' }]);
    expect(parsed.events).toHaveLength(2);
  });

  it('RD-06: a missing run id or timestamp is kept for the aggregator to judge', () => {
    const parsed = parseTelemetryJsonl(
      line({ eventName: 'run.started', attributes: {} }),
    );

    // Not a parse error: the aggregator reports it as a data-quality issue.
    expect(parsed.errors).toEqual([]);
    expect(parsed.events[0]?.runId).toBeUndefined();

    const snapshot = aggregateMetrics(parsed.events);

    expect(snapshot.dataQuality.issues.map((issue) => issue.code)).toContain(
      'MISSING_RUN_ID',
    );
  });

  it('RD-07: an empty document gives no events and no errors', () => {
    expect(parseTelemetryJsonl('')).toEqual({
      events: [],
      errors: [],
      lineCount: 0,
    });
  });

  it('RD-08: attributes keep only primitive values', () => {
    const parsed = parseTelemetryJsonl(
      line({
        eventName: 'tool.call.succeeded',
        attributes: {
          tool: 'search_places',
          nested: { a: 1 },
          list: [1],
          count: 2,
        },
      }),
    );

    expect(parsed.events[0]?.attributes).toEqual({
      tool: 'search_places',
      count: 2,
    });
  });

  it('RD-09: CRLF line endings are handled', () => {
    const parsed = parseTelemetryJsonl(
      `${line(started)}\r\n${line(started)}\r\n`,
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.events).toHaveLength(2);
  });

  it('RD-10: the reader and the aggregator compose', () => {
    const parsed = parseTelemetryJsonl(
      [
        line(started),
        line({ ...started, eventName: 'run.completed', durationMs: 12 }),
        'garbage',
      ].join('\n'),
    );
    const snapshot = aggregateMetrics(parsed.events);

    expect(parsed.errors).toHaveLength(1);
    expect(snapshot.runCount).toBe(1);
    expect(snapshot.planDurationMs.p50).toBe(12);
  });
});
