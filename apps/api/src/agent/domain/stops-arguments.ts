import { parseStops, type PlanStop } from './plan-stop.js';

/**
 * Validates the raw arguments of a tool whose only argument is a stop list.
 *
 * `stops` is structured, so it is validated by `parseStops` rather than by the
 * scalar argument rules. Unknown keys (including `userId`, `groupId` or a
 * model-supplied `price`) are rejected first, before any lookup.
 *
 * Shared by `compute_cost` and `validate_plan` so the two tools cannot drift
 * apart on what a valid stop list is.
 */
export type ParsedStopsArguments =
  | { readonly ok: true; readonly value: readonly PlanStop[] }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ARGUMENTS' | 'SCHEMA';
      readonly message: string;
    };

export function parseStopsArguments(raw: unknown): ParsedStopsArguments {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENTS',
      message: 'Arguments must be an object',
    };
  }

  for (const key of Object.keys(raw)) {
    if (key !== 'stops') {
      return {
        ok: false,
        code: 'INVALID_ARGUMENTS',
        message: `Unknown argument "${key}"`,
      };
    }
  }

  return parseStops((raw as Record<string, unknown>).stops);
}
