import { describe, expect, it } from 'vitest';

import { buildTelemetryEvent } from './event.js';
import { createDurableTelemetrySink } from './sink.js';

const AT = '2026-12-20T00:00:00.000Z';

function event(runId: string) {
  const built = buildTelemetryEvent('run.started', { runId }, AT);

  if (built === null) {
    throw new Error('the fixture event must be valid');
  }

  return built;
}

describe('durable telemetry sink', () => {
  it('DS-01: events are written in order', async () => {
    const written: string[] = [];
    const sink = createDurableTelemetrySink({
      append: async (entry) => {
        // A slow first write must not let the second overtake it.
        await new Promise((resolve) =>
          setTimeout(resolve, entry.runId === 'r1' ? 5 : 0),
        );
        written.push(entry.runId as string);
      },
    });

    sink(event('r1'));
    sink(event('r2'));
    sink(event('r3'));
    await sink.flush();

    expect(written).toEqual(['r1', 'r2', 'r3']);
  });

  it('DS-02: a failing write never throws and never stops the next one', async () => {
    const written: string[] = [];
    let calls = 0;
    const sink = createDurableTelemetrySink({
      append: async (entry) => {
        calls += 1;

        if (calls === 1) {
          throw new Error('database unavailable');
        }

        written.push(entry.runId as string);
      },
    });

    expect(() => sink(event('r1'))).not.toThrow();
    sink(event('r2'));
    await sink.flush();

    expect(written).toEqual(['r2']);
  });

  it('DS-03: the queue is bounded, so a dead store cannot grow memory', async () => {
    let calls = 0;
    const sink = createDurableTelemetrySink(
      {
        // Never settles: the queue fills up.
        append: () => {
          calls += 1;

          return new Promise<void>(() => undefined);
        },
      },
      { maxPending: 2 },
    );

    for (let index = 0; index < 10; index += 1) {
      sink(event(`r${index}`));
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
    // Two in flight at most; the rest were dropped, not buffered.
    expect(calls).toBeLessThanOrEqual(2);
  });
});
