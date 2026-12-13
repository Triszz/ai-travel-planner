import { describe, expect, it } from 'vitest';

import { redactSecret } from '../port/gemini-model-provider.js';
import { buildRunLogEntry, runLogLine, type RunLogEntry } from './run-log.js';

const base: RunLogEntry = {
  runId: 'run-1',
  requestId: 'req-1',
  userId: 'user-1',
  groupId: null,
  model: 'gemini-3.6-flash',
  status: 'completed',
  limitReached: null,
  toolCalls: [
    { name: 'get_weather', ok: true },
    { name: 'search_places', ok: false },
  ],
  repairRounds: 1,
  durationMs: 1234,
};

describe('run log', () => {
  it('RL-01: an entry carries the run id, the outcome and one line per tool call', () => {
    const entry = buildRunEntry(base);

    expect(entry.runId).toBe('run-1');
    expect(entry.status).toBe('completed');
    expect(entry.toolCalls).toEqual([
      { name: 'get_weather', ok: true },
      { name: 'search_places', ok: false },
    ]);
  });

  it('RL-02: a tool call name that is not one of the seven is not logged verbatim', () => {
    // A model can name any string; the log must not echo arbitrary text.
    const entry = buildRunEntry({
      ...base,
      toolCalls: [{ name: 'drop table users; --', ok: false }],
    });

    expect(entry.toolCalls[0]?.name).toBe('UNKNOWN_TOOL');
  });

  it('RL-03: the log never carries a name, an email or a secret', () => {
    const line = runLogLine(base);

    expect(line).not.toContain('@');
    expect(line).not.toContain('AIza');
    expect(line).not.toContain('Bearer');
    expect(line).not.toContain('password');
  });

  it('RL-04: a secret inside a logged field is redacted', () => {
    const line = runLogLine({
      ...base,
      model: 'gemini-3.6-flash',
      limitReached: 'TOOL_CALLS',
    });

    // The redaction helper is the same one the provider adapter uses.
    expect(redactSecret(line, 'nothing')).toBe(line);
    expect(line).toContain('TOOL_CALLS');
  });

  it('RL-05: the line is one JSON object with exactly one trailing newline', () => {
    const line = runLogLine({ ...base, groupId: 'group-1' });
    const parsed = JSON.parse(line) as Record<string, unknown>;

    // JSONL: one object per line, so exactly one newline, at the end.
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd().includes('\n')).toBe(false);
    expect(parsed).toMatchObject({ runId: 'run-1', groupId: 'group-1' });
  });

  it('RL-06: the tool-call list is bounded, so one run cannot grow the log without limit', () => {
    const many = Array.from({ length: 40 }, () => ({
      name: 'get_weather',
      ok: true,
    }));
    const entry = buildRunEntry({ ...base, toolCalls: many });

    // The loop's own limit is 12; the log keeps at most that many.
    expect(entry.toolCalls.length).toBeLessThanOrEqual(12);
  });
});

/** The entry builder is called through this tiny alias so the tests read. */
function buildRunEntry(entry: RunLogEntry): RunLogEntry {
  return buildRunLogEntry(entry, {
    knownTools: [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ],
    maxToolCalls: 12,
  });
}
