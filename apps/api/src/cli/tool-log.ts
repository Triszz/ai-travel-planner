import type { ObservedToolCall } from '../agent/loop/agent-loop.js';

/**
 * One line of `tool-log.jsonl`.
 *
 * The required fields are the ones `travel-eval/README.md` documents
 * (`requestId`, `seq`, `tool`, `args`), and `args` is exactly what the model
 * sent: a caller must be able to see a malformed call as malformed, so nothing
 * is repaired or normalised on the way to the log.
 *
 * The extra fields are correlation and outcome evidence. They are additive, so
 * the evaluator reads the same line it would read without them.
 */
export interface ToolLogLine {
  readonly requestId: string;
  readonly runId: string;
  readonly seq: number;
  readonly tool: string;
  readonly args: unknown;
  readonly callId: string;
  readonly ok: boolean;
  readonly code: string | null;
}

export function toolLogLine(input: {
  readonly requestId: string;
  readonly runId: string;
  readonly call: ObservedToolCall;
}): ToolLogLine {
  return {
    requestId: input.requestId,
    runId: input.runId,
    seq: input.call.seq,
    tool: input.call.name,
    args: input.call.arguments,
    callId: input.call.id,
    ok: input.call.ok,
    code: input.call.code,
  };
}
