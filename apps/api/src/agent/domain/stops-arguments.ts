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

/**
 * The shape of `stops`, spelled out for the model.
 *
 * `stops` is a structured argument: the model-facing schema declares it as an
 * array (`ARGUMENTS` in each tool, rendered by the provider adapter), so this
 * text must describe an array too, never a JSON string. Without it the model
 * copies the plan JSON shape it is asked to reply with (`placeId`, `startAt`,
 * `selectedItems`, `memberIds`) into the tools, which take the contract's own
 * shape instead (agent-tools-contract §2.3). The two are deliberately
 * different, so each tool that takes `stops` includes this sentence in its
 * description.
 */
export const STOPS_SHAPE_HINT =
  'stops is an array of {"date":"YYYY-MM-DD","place":"place id","start":"HH:MM","end":"HH:MM","items":[{"item":"menu item id","qty":1,"for":["me"]}]}. "start" and "end" are 24-hour HH:MM (no seconds) and "end" must be after "start". This is NOT the plan JSON shape: use date/place/start/end/items, never placeId/startAt/endAt/selectedItems, and `for` takes participant aliases (me, m1, ...) never user ids.';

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

  const stops = (raw as Record<string, unknown>).stops;

  // The contract declares `stops` as a list, so a model sends an array. A
  // direct caller may send the same value as JSON text; both are accepted and
  // both go through the one schema check below.
  if (typeof stops === 'string') {
    let parsed: unknown;

    try {
      parsed = JSON.parse(stops);
    } catch {
      return {
        ok: false,
        code: 'SCHEMA',
        message: '"stops" must be JSON text of a stop array',
      };
    }

    return parseStops(parsed);
  }

  return parseStops(stops);
}
