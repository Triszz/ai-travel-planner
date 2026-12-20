import { describe, expect, it, vi } from 'vitest';

import {
  buildTelemetryEvent,
  isoTimestamp,
  TELEMETRY_EVENTS,
  TELEMETRY_EVENT_NAMES,
  telemetryLine,
  type TelemetryEvent,
} from './event.js';
import { createTelemetryRecorder } from './recorder.js';
import { createFileTelemetrySink, createMemoryTelemetrySink } from './sink.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const AT = '2026-12-19T16:20:31.412Z';

function build(
  eventName: Parameters<typeof buildTelemetryEvent>[0],
  context: Parameters<typeof buildTelemetryEvent>[1] = {},
): TelemetryEvent {
  const event = buildTelemetryEvent(eventName, context, AT);

  if (event === null) {
    throw new Error('the event was rejected');
  }

  return event;
}

describe('telemetry event contract', () => {
  it('EV-01: every event carries the required base fields', () => {
    const event = build('run.started', { runId: 'run-1', requestId: 'req-1' });

    expect(event).toMatchObject({
      timestamp: AT,
      level: 'info',
      service: 'api',
      eventName: 'run.started',
      mode: 'agent',
      status: 'started',
      runId: 'run-1',
      requestId: 'req-1',
    });
    expect(event.attributes).toEqual({});
  });

  it('EV-02: the timestamp is UTC ISO 8601 with milliseconds', () => {
    expect(isoTimestamp(Date.UTC(2026, 11, 19, 16, 20, 31, 412))).toBe(AT);
    expect(isoTimestamp(0)).toBe('1970-01-01T00:00:00.000Z');

    // Round-trips and is unambiguous: no local offset can slip in.
    expect(new Date(AT).toISOString()).toBe(AT);
  });

  it('EV-03: a missing identifier is absent, never null or fabricated', () => {
    const event = build('run.started');

    expect('runId' in event).toBe(false);
    expect('requestId' in event).toBe(false);
    expect('planId' in event).toBe(false);
    expect(JSON.stringify(event)).not.toContain('null');
  });

  it('EV-04: a duration must be a non-negative whole number', () => {
    expect(build('run.completed', { durationMs: 1234 }).durationMs).toBe(1234);
    expect('durationMs' in build('run.completed', { durationMs: -5 })).toBe(
      false,
    );
    expect('durationMs' in build('run.completed', { durationMs: 1.5 })).toBe(
      false,
    );

    const recorder = createTelemetryRecorder({
      sink: () => undefined,
      monotonic: () => 10,
    });

    // A monotonic clock that appears to go backwards never yields a negative.
    expect(recorder.since(50)).toBe(0);
  });

  it('EV-05: only catalogued event names exist', () => {
    expect(TELEMETRY_EVENT_NAMES).toContain('run.started');
    expect(TELEMETRY_EVENT_NAMES).toContain('validator.rejected');
    // @ts-expect-error a name outside the catalog is a type error
    expect(() => buildTelemetryEvent('run.exploded', {}, AT)).toBeDefined();
  });

  it('EV-06: status and level come from the catalog, not the caller', () => {
    expect(build('run.failed').status).toBe('error');
    expect(build('run.failed').level).toBe('error');
    expect(build('run.timed_out').status).toBe('timeout');
    expect(build('validator.passed').status).toBe('success');
  });

  it('EV-07: the line is one JSON object with one trailing newline', () => {
    const line = telemetryLine(build('run.completed', { durationMs: 5 }));
    const parsed = JSON.parse(line) as TelemetryEvent;

    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd().includes('\n')).toBe(false);
    expect(parsed.eventName).toBe('run.completed');
    expect(parsed.durationMs).toBe(5);
  });

  it('EV-08: every catalogued event builds with the context it requires', () => {
    for (const name of TELEMETRY_EVENT_NAMES) {
      // A lifecycle event requires an explicit mode and request id; every
      // other event is an agent span and builds on its own.
      const spec = TELEMETRY_EVENTS[name] as {
        readonly status: string;
        readonly mode?: string;
      };
      const event = build(
        name,
        spec.mode === 'request' ? { mode: 'manual', requestId: 'req-1' } : {},
      );

      expect(event.eventName).toBe(name);
      expect(spec.status).toBe(event.status);
    }
  });

  it('EV-09: a lifecycle event states its own mode, never a default', () => {
    expect(
      build('request.opened', { mode: 'manual', requestId: 'r-1' }).mode,
    ).toBe('manual');
    expect(
      build('request.opened', { mode: 'agent', requestId: 'r-1' }).mode,
    ).toBe('agent');
    expect(build('plan.saved', { mode: 'manual', requestId: 'r-1' }).mode).toBe(
      'manual',
    );

    // No mode, an unknown mode, or no id: rejected, never written as `agent`.
    expect(buildTelemetryEvent('request.opened', {}, AT)).toBeNull();
    expect(
      buildTelemetryEvent(
        'request.opened',
        // @ts-expect-error an unknown mode is a type error and a runtime drop
        { mode: 'robot', requestId: 'r-1' },
        AT,
      ),
    ).toBeNull();
    expect(
      buildTelemetryEvent('request.opened', { mode: 'agent' }, AT),
    ).toBeNull();
  });

  it('EV-10: an agent span ignores a mode it is given', () => {
    // The mode of a run span is a property of where it comes from, not of the
    // caller: no manual request produces a run span.
    const event = build('run.started', { mode: 'manual', runId: 'run-1' });

    expect(event.mode).toBe('agent');
  });
});

describe('telemetry recorder', () => {
  it('RC-01: one run keeps one correlation id across every span', () => {
    const { sink, events } = createMemoryTelemetrySink();
    const recorder = createTelemetryRecorder({ sink });
    const identity = { runId: 'run-1', requestId: 'run-1' };

    recorder.emit('run.started', identity);
    recorder.emit('model.call.started', identity);
    recorder.emit('tool.call.succeeded', identity);
    recorder.emit('run.completed', identity);

    expect(events).toHaveLength(4);
    expect(new Set(events.map((event) => event.runId))).toEqual(
      new Set(['run-1']),
    );
  });

  it('RC-02: a throwing sink never propagates', () => {
    const recorder = createTelemetryRecorder({
      sink: () => {
        throw new Error('disk is gone');
      },
    });

    expect(() => recorder.emit('run.started')).not.toThrow();
  });

  it('RC-03: durations come from the monotonic clock, rounded and clamped', () => {
    let mono = 100;
    const recorder = createTelemetryRecorder({
      sink: () => undefined,
      monotonic: () => mono,
    });
    const mark = recorder.mark();

    mono = 100.6;
    expect(recorder.since(mark)).toBe(1);
    mono = 250;
    expect(recorder.since(mark)).toBe(150);
  });

  it('RC-04: the wall clock is used only for the timestamp', () => {
    const { sink, events } = createMemoryTelemetrySink();
    const recorder = createTelemetryRecorder({
      sink,
      now: () => Date.UTC(2026, 11, 19, 16, 20, 31, 412),
      monotonic: () => 0,
    });

    recorder.emit('run.started');

    expect(events[0]?.timestamp).toBe(AT);
  });
});

describe('telemetry sink', () => {
  it('SK-01: the file sink appends JSONL that can be read back per run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atp-telemetry-'));
    const path = join(dir, 'nested', 'telemetry.jsonl');
    const sink = createFileTelemetrySink(path);

    sink(build('run.started', { runId: 'run-1' }));
    sink(
      build('tool.call.succeeded', {
        runId: 'run-1',
        attributes: { tool: 'search_places' },
      }),
    );
    sink(build('run.completed', { runId: 'run-1', durationMs: 7 }));

    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');

    expect(lines).toHaveLength(3);
    const forRun = lines
      .map((line) => JSON.parse(line) as TelemetryEvent)
      .filter((event) => event.runId === 'run-1');

    expect(forRun.map((event) => event.eventName)).toEqual([
      'run.started',
      'tool.call.succeeded',
      'run.completed',
    ]);
  });

  it('SK-02: a failing write is contained, not thrown', () => {
    const sink = createFileTelemetrySink(
      join(tmpdir(), 'atp-telemetry-file', '\u0000invalid', 'x.jsonl'),
    );

    expect(() => sink(build('run.started'))).not.toThrow();
  });

  it('SK-03: the stdout option writes the same line and still appends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atp-telemetry-'));
    const path = join(dir, 'telemetry.jsonl');
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    try {
      createFileTelemetrySink(path, { stdout: true })(build('run.started'));

      expect(write).toHaveBeenCalledOnce();
      expect(String(write.mock.calls[0]?.[0])).toContain('"run.started"');
      expect(readFileSync(path, 'utf8')).toContain('"run.started"');
    } finally {
      write.mockRestore();
    }
  });
});
