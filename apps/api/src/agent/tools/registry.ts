import type { ArgumentSpec } from '../domain/tool-arguments.js';
import {
  fail,
  type AgentTool,
  type ToolContext,
  type ToolResult,
} from './tool.js';

/**
 * The one registry of agent tools.
 *
 * Exactly the seven tools of the contract are exposed. The registry is the
 * only way the model reaches backend data: the loop never holds a repository,
 * and a tool name that is not registered is rejected before dispatch.
 *
 * The registry is also the **single parse boundary**: it parses untrusted
 * arguments once and passes the validated value to `execute`, so a tool can
 * never receive raw model arguments.
 *
 * A duplicate name, a missing tool or an eighth name is a programming error
 * and throws at startup, not at request time.
 */

export const SEVEN_TOOL_NAMES = [
  'get_profile',
  'search_places',
  'get_menu',
  'get_travel_time',
  'get_weather',
  'compute_cost',
  'validate_plan',
] as const;

export type SevenToolName = (typeof SEVEN_TOOL_NAMES)[number];

/** The tool-error codes, used to check a result's envelope shape. */
const TOOL_ERROR_CODES = [
  'INVALID_ARGUMENTS',
  'NOT_AUTHORIZED',
  'NOT_FOUND',
  'NOT_CANDIDATE',
  'NO_DATA',
  'LIMIT_EXCEEDED',
] as const;

/**
 * What one dispatch really did, for a telemetry observer.
 *
 * The structure verdicts are the actual validation results, never a guess:
 *
 * - `argumentStructure` is `valid` only when the tool's own parser accepted
 *   the model's arguments.
 * - `outputStructure` checks the result envelope (a discriminated
 *   `ToolResult`: `ok` with data, or a failure with a known code and a
 *   message). It is `not_checked` when no result exists (a timeout), and it
 *   deliberately says nothing about the deep shape of `data`: no tool yet
 *   declares a data schema, so claiming more would be a guess.
 */
export interface DispatchObservation {
  readonly tool: string;
  readonly argumentStructure: 'valid' | 'invalid';
  readonly outputStructure: 'valid' | 'invalid' | 'not_checked';
  readonly outcome: 'ok' | 'error';
  readonly code: string | null;
}

export type DispatchObserver = (observation: DispatchObservation) => void;

/** Whether a result is a well-formed `ToolResult`. */
function envelopeIsValid(result: ToolResult<unknown>): boolean {
  if (typeof result !== 'object' || result === null) {
    return false;
  }

  if (result.ok === true) {
    return 'data' in result && result.data !== undefined;
  }

  if (result.ok === false) {
    return (
      (TOOL_ERROR_CODES as readonly string[]).includes(result.code) &&
      typeof result.message === 'string' &&
      result.message.length > 0
    );
  }

  return false;
}

/** Reports one dispatch, exactly once, without ever failing the call. */
function observeDispatch(
  observe: DispatchObserver | undefined,
  observation: DispatchObservation,
): void {
  if (observe === undefined) {
    return;
  }

  try {
    observe(Object.freeze(observation));
  } catch {
    // Telemetry is evidence, never a reason for a call to fail.
  }
}

export class ToolRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolRegistryError';
  }
}

/** Any registered tool, with its parsed value erased to `unknown`. */
export type AnyTool = AgentTool<unknown, unknown>;

export interface RegisteredToolMetadata {
  readonly name: string;
  readonly description: string;
  readonly arguments: ArgumentSpec;
}

export class ToolRegistry {
  private readonly tools = new Map<string, AnyTool>();

  register(tool: AnyTool): void {
    if (!(SEVEN_TOOL_NAMES as readonly string[]).includes(tool.name)) {
      throw new ToolRegistryError(
        `"${tool.name}" is not one of the seven agent tools.`,
      );
    }

    if (this.tools.has(tool.name)) {
      throw new ToolRegistryError(`Tool "${tool.name}" is registered twice.`);
    }

    this.tools.set(tool.name, tool);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  missing(): string[] {
    return SEVEN_TOOL_NAMES.filter((name) => !this.tools.has(name));
  }

  assertComplete(): void {
    const missing = this.missing();

    if (missing.length > 0) {
      throw new ToolRegistryError(
        `Missing agent tool${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`,
      );
    }
  }

  /** The model-facing metadata of every registered tool. */
  metadata(): RegisteredToolMetadata[] {
    return [...this.tools.values()]
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        arguments: tool.arguments,
      }))
      .sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
  }

  /**
   * Parses the arguments once, then executes one tool.
   *
   * Never throws: an unknown tool, an invalid argument or a tool failure is a
   * structured result for the model.
   *
   * `observe` is an optional telemetry observer. It receives the real
   * validation verdicts of this dispatch and can never change its result: a
   * throwing observer is contained.
   */
  async dispatch(
    name: string,
    rawArguments: unknown,
    context: ToolContext,
    observe?: DispatchObserver,
  ): Promise<ToolResult<unknown>> {
    const result = await this.dispatchObserved(
      name,
      rawArguments,
      context,
      observe,
    );

    return result.result;
  }

  private async dispatchObserved(
    name: string,
    rawArguments: unknown,
    context: ToolContext,
    observe: DispatchObserver | undefined,
  ): Promise<{
    readonly result: ToolResult<unknown>;
    readonly argumentStructure: 'valid' | 'invalid';
  }> {
    const tool = this.tools.get(name);

    if (!tool) {
      const result = fail(
        'INVALID_ARGUMENTS',
        `Unknown tool ${JSON.stringify(name)}. Available: ${this.names().join(', ')}.`,
      );

      observeDispatch(observe, {
        tool: 'UNKNOWN_TOOL',
        argumentStructure: 'invalid',
        outputStructure: envelopeIsValid(result) ? 'valid' : 'invalid',
        outcome: 'error',
        code: result.ok ? null : result.code,
      });

      return { result, argumentStructure: 'invalid' };
    }

    let parsed;

    try {
      parsed = tool.parse(rawArguments);
    } catch {
      // A parser bug must not escape the boundary or leak its message.
      const result = fail(
        'INVALID_ARGUMENTS',
        'The arguments could not be parsed.',
      );

      observeDispatch(observe, {
        tool: name,
        argumentStructure: 'invalid',
        outputStructure: envelopeIsValid(result) ? 'valid' : 'invalid',
        outcome: 'error',
        code: result.ok ? null : result.code,
      });

      return { result, argumentStructure: 'invalid' };
    }

    if (!parsed.ok) {
      const result = fail('INVALID_ARGUMENTS', parsed.message);

      observeDispatch(observe, {
        tool: name,
        argumentStructure: 'invalid',
        outputStructure: envelopeIsValid(result) ? 'valid' : 'invalid',
        outcome: 'error',
        code: result.ok ? null : result.code,
      });

      return { result, argumentStructure: 'invalid' };
    }

    let result: ToolResult<unknown>;

    try {
      result = await tool.execute(parsed.value, context);
    } catch {
      result = fail(
        'NO_DATA',
        `The tool ${JSON.stringify(name)} failed unexpectedly.`,
      );
    }

    observeDispatch(observe, {
      tool: name,
      argumentStructure: 'valid',
      outputStructure: envelopeIsValid(result) ? 'valid' : 'invalid',
      outcome: result.ok ? 'ok' : 'error',
      code: result.ok ? null : result.code,
    });

    return { result, argumentStructure: 'valid' };
  }
}
