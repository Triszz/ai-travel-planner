/**
 * Collection-stage tool restriction.
 *
 * The frozen design (`CANDIDATE-WORKFLOW-C3-IMPLEMENTATION-PLAN.md` §A1–A2)
 * fixes the collection tool subset while keeping `ToolRegistry` and
 * `SEVEN_TOOL_NAMES` unchanged. Enforcement is additive and happens before
 * dispatch, never through prompt text alone.
 */
import {
  SEVEN_TOOL_NAMES,
  type SevenToolName,
  type ToolRegistry,
  type DispatchObservation,
} from '../tools/registry.js';
import type { ToolResult, ToolContext } from '../tools/tool.js';

export const COLLECTION_TOOL_NAMES = [
  'get_profile',
  'search_places',
  'get_menu',
  'get_weather',
] as const;

export type CollectionToolName = (typeof COLLECTION_TOOL_NAMES)[number];

export const COLLECTION_DISALLOWED_TOOL_NAMES = [
  'get_travel_time',
  'compute_cost',
  'validate_plan',
] as const satisfies readonly SevenToolName[];

/** The collection subset of a registry's model-facing tool definitions. */
export function collectionToolMetadata(registry: ToolRegistry) {
  const allowed = new Set<string>(COLLECTION_TOOL_NAMES);
  return registry.metadata().filter((tool) => allowed.has(tool.name));
}

export interface StageScopedToolDispatch {
  readonly allowed: readonly SevenToolName[];
  dispatch(
    name: string,
    rawArguments: unknown,
    context: ToolContext,
    observe?: (observation: DispatchObservation) => void,
  ): Promise<ToolResult<unknown>>;
}

/**
 * Wraps a `ToolRegistry` so only the collection allowlist can be dispatched.
 *
 * A disallowed call is answered with `INVALID_ARGUMENTS` before any tool's
 * `parse` or `execute` runs, and the caller's observer still sees the real
 * rejection. `ToolRegistry` itself is unchanged for every legacy consumer.
 */
export function stageScopedToolDispatch(
  registry: ToolRegistry,
  allowed: readonly SevenToolName[] = COLLECTION_TOOL_NAMES,
): StageScopedToolDispatch {
  const allowlist = new Set<string>(allowed);

  for (const name of allowlist) {
    if (!(SEVEN_TOOL_NAMES as readonly string[]).includes(name)) {
      throw new Error(`"${name}" is not one of the seven agent tools.`);
    }
  }

  return {
    allowed: [...allowlist] as readonly SevenToolName[],
    async dispatch(name, rawArguments, context, observe) {
      if (!allowlist.has(name)) {
        const result: ToolResult<unknown> = {
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message: `Tool ${JSON.stringify(name)} is not allowed in the collection stage.`,
        };

        try {
          observe?.({
            tool: 'UNKNOWN_TOOL',
            argumentStructure: 'invalid',
            outputStructure: 'valid',
            outcome: 'error',
            code: 'INVALID_ARGUMENTS',
          });
        } catch {
          // Telemetry stays observational.
        }

        return result;
      }

      return registry.dispatch(name, rawArguments, context, observe);
    },
  };
}
