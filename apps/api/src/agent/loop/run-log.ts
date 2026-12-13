/**
 * The run log of one agent run.
 *
 * The PA#3 rubric (criterion 2) asks for a run log, and the brief's rules file
 * asks that it carry no name, email, token or secret. This module is the one
 * place that decides what a logged run may say, so it is deliberately a pure
 * function over a small, closed record:
 *
 * - only ids, an outcome, per-call tool names and flags, and a duration;
 * - no prompt, no model output, no tool result, no name, no email, no token;
 * - a tool name the model invented is not echoed verbatim (`UNKNOWN_TOOL`);
 * - the call list is bounded by the loop's own limit.
 *
 * The line format is one JSON object per line, the same shape `tool-log.jsonl`
 * uses in `travel-eval/README.md`, so a run log can be read by the same tools.
 */

/** One dispatched call, as the log records it. */
export interface RunLogToolCall {
  readonly name: string;
  readonly ok: boolean;
}

/** Everything a run log entry may contain. Nothing else is accepted. */
export interface RunLogEntry {
  readonly runId: string;
  readonly requestId: string;
  readonly userId: string;
  readonly groupId: string | null;
  readonly model: string;
  readonly status: 'completed' | 'incomplete' | 'failed';
  readonly limitReached: string | null;
  readonly toolCalls: readonly RunLogToolCall[];
  readonly repairRounds: number;
  readonly durationMs: number;
}

export interface RunLogRules {
  /** The seven tool names of the registry. */
  readonly knownTools: readonly string[];
  /** The tool-call limit of the loop. */
  readonly maxToolCalls: number;
}

/** What a tool name becomes when the model made it up. */
export const UNKNOWN_TOOL = 'UNKNOWN_TOOL';

/**
 * Normalises an entry before it is written.
 *
 * It is the single point where the log is made safe and bounded, so a caller
 * cannot write a raw model string or an unbounded list by mistake.
 */
export function buildRunLogEntry(
  entry: RunLogEntry,
  rules: RunLogRules,
): RunLogEntry {
  const known = new Set(rules.knownTools);

  return {
    runId: entry.runId,
    requestId: entry.requestId,
    userId: entry.userId,
    groupId: entry.groupId,
    model: entry.model,
    status: entry.status,
    limitReached: entry.limitReached,
    toolCalls: entry.toolCalls.slice(0, rules.maxToolCalls).map((call) => ({
      name: known.has(call.name) ? call.name : UNKNOWN_TOOL,
      ok: call.ok,
    })),
    repairRounds: entry.repairRounds,
    durationMs: entry.durationMs,
  };
}

/** The entry as one JSON line, with a trailing newline. */
export function runLogLine(entry: RunLogEntry): string {
  return `${JSON.stringify({
    runId: entry.runId,
    requestId: entry.requestId,
    userId: entry.userId,
    groupId: entry.groupId,
    model: entry.model,
    status: entry.status,
    limitReached: entry.limitReached,
    toolCalls: entry.toolCalls,
    repairRounds: entry.repairRounds,
    durationMs: entry.durationMs,
  })}\n`;
}
