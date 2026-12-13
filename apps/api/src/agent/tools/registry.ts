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
   */
  async dispatch(
    name: string,
    rawArguments: unknown,
    context: ToolContext,
  ): Promise<ToolResult<unknown>> {
    const tool = this.tools.get(name);

    if (!tool) {
      return fail(
        'INVALID_ARGUMENTS',
        `Unknown tool ${JSON.stringify(name)}. Available: ${this.names().join(', ')}.`,
      );
    }

    let parsed;

    try {
      parsed = tool.parse(rawArguments);
    } catch {
      // A parser bug must not escape the boundary or leak its message.
      return fail('INVALID_ARGUMENTS', 'The arguments could not be parsed.');
    }

    if (!parsed.ok) {
      return fail('INVALID_ARGUMENTS', parsed.message);
    }

    try {
      return await tool.execute(parsed.value, context);
    } catch {
      return fail(
        'NO_DATA',
        `The tool ${JSON.stringify(name)} failed unexpectedly.`,
      );
    }
  }
}
