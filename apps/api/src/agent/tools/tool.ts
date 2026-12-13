/**
 * The tool envelope.
 *
 * A tool is a boundary between the model and the backend's data:
 *
 * - `raw` arguments are untrusted, model-supplied values. They are parsed
 *   **exactly once**, at the registry boundary, by `parse`.
 * - `execute` receives the parsed, validated value. It never sees raw
 *   arguments, so it cannot accidentally re-validate or treat parsed data as
 *   untrusted input again.
 * - `context` is supplied by the caller from the authenticated session. It is
 *   never read from the arguments, so a model cannot name another user.
 *
 * A tool never throws for a bad argument or a missing record: it returns a
 * `ToolResult`, because a tool error is data for the model, not an HTTP
 * failure (`agent-tools-contract.md` §1.9).
 */

import type { ArgumentSpec } from '../domain/tool-arguments.js';

export type ToolErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'NOT_AUTHORIZED'
  | 'NOT_FOUND'
  | 'NOT_CANDIDATE'
  | 'NO_DATA'
  | 'LIMIT_EXCEEDED';

export type ToolResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: ToolErrorCode;
      readonly message: string;
    };

/**
 * The outcome of parsing raw arguments.
 *
 * `SCHEMA` is the plan-stop schema vocabulary; `INVALID_ARGUMENTS` is the
 * tool-argument vocabulary. Both are rejected before any lookup.
 */
export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ARGUMENTS' | 'SCHEMA';
      readonly message: string;
    };

/**
 * The authenticated context of a tool call.
 *
 * Only what the session can prove is here. A group-scoped tool receives the
 * caller's group id from this context, never from the model.
 */
export interface ToolContext {
  /** The authenticated user, from the verified access token. */
  readonly userId: string;
  /** The caller's group, when the request is group-scoped. */
  readonly groupId: string | null;
  /** The id of this authenticated planning request, when one exists. */
  readonly requestId?: string;
  /** The requested dates of this run, when the service supplied them. */
  readonly dates?: readonly string[];
  /** The requested hours window of this run, when supplied. */
  readonly hours?: { readonly from: string; readonly to: string };
  /** Where the day starts, when the service supplied it. */
  readonly startingPoint?: string;
  /** The individual budget amount, when the request configured one. */
  readonly amountVnd?: number;
  /** The forecast anchor date (YYYY-MM-DD), when supplied. */
  readonly asOf?: string;
}

/** A tool specification: one parser, one typed executor. */
export interface ToolSpec<TValue, TData> {
  readonly name: string;
  readonly description: string;
  readonly arguments: ArgumentSpec;
  parse(raw: unknown): ParseResult<TValue>;
  execute(value: TValue, context: ToolContext): Promise<ToolResult<TData>>;
}

/** A tool as produced by {@link defineTool}. */
export interface AgentTool<TValue, TData> {
  readonly name: string;
  readonly description: string;
  readonly arguments: ArgumentSpec;
  parse(raw: unknown): ParseResult<TValue>;
  /** Runs the parsed value. The registry calls this, never `run`. */
  execute(value: TValue, context: ToolContext): Promise<ToolResult<TData>>;
  /** Convenience for tests and direct callers: parse, then execute. */
  run(raw: unknown, context: ToolContext): Promise<ToolResult<TData>>;
}

/**
 * Builds a tool whose `execute` only ever receives a parsed value.
 *
 * The returned `run` parses first, so a direct caller cannot skip validation.
 */
export function defineTool<TValue, TData>(
  spec: ToolSpec<TValue, TData>,
): AgentTool<TValue, TData> {
  return {
    name: spec.name,
    description: spec.description,
    arguments: spec.arguments,
    parse: (raw) => spec.parse(raw),
    execute: (value, context) => spec.execute(value, context),
    async run(raw, context) {
      const parsed = spec.parse(raw);

      if (!parsed.ok) {
        return fail('INVALID_ARGUMENTS', parsed.message);
      }

      return spec.execute(parsed.value, context);
    },
  };
}

export function ok<T>(data: T): ToolResult<T> {
  return { ok: true, data };
}

export function fail<T>(code: ToolErrorCode, message: string): ToolResult<T> {
  return { ok: false, code, message };
}
