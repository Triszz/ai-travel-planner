/**
 * Stop parsing.
 *
 * `compute_cost` and `validate_plan` take `stops`, in the same shape as a plan
 * stop (`travel-eval/README.md`, *Plans*; `agent-tools-contract.md` §2.3):
 *
 * ```ts
 * { date: 'YYYY-MM-DD', place: string, start: 'HH:MM', end: 'HH:MM',
 *   items: Array<{ item: string, qty?: number, for?: string[] }> }
 * ```
 *
 * This is the **schema** step: it checks shape only, before any business rule
 * (existence, opening hours, travel, money, rain) runs. It is the equivalent
 * of the backend's "model output is validated against a schema before the
 * validator sees it" rule.
 *
 * Unknown keys are rejected. A model that sends `memberId` or `price` is
 * sending something the contract does not allow, and silently ignoring it
 * would hide a mistake or an injection attempt.
 */

import { parseClockTime } from '../../places/domain/opening-hours.js';

export interface PlanStopItem {
  readonly item: string;
  readonly qty: number;
  readonly for: readonly string[] | null;
}

export interface PlanStop {
  readonly date: string;
  readonly place: string;
  readonly start: string;
  readonly end: string;
  readonly items: readonly PlanStopItem[];
}

export type ParsedStops =
  | { readonly ok: true; readonly value: readonly PlanStop[] }
  | { readonly ok: false; readonly code: 'SCHEMA'; readonly message: string };

const STOP_KEYS = new Set(['date', 'place', 'start', 'end', 'items']);
const ITEM_KEYS = new Set(['item', 'qty', 'for']);

/**
 * The largest number of stops a plan may contain.
 *
 * `M3_DESIGN.md` bounds the array so a model cannot spend the run's tool budget
 * by returning an unbounded plan. The limit is enforced here, once, at the
 * schema step, so every entry point shares it.
 */
export const MAX_STOPS = 50;

function schema(message: string): ParsedStops {
  return { ok: false, code: 'SCHEMA', message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
): string | null {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return key;
    }
  }

  return null;
}

/**
 * Parses a stop list.
 *
 * Returns the normalised stops (`qty` defaulted to 1, `for` kept as `null`
 * when omitted) or a `SCHEMA` error naming the first problem.
 */
export function parseStops(raw: unknown): ParsedStops {
  if (!Array.isArray(raw) || raw.length === 0) {
    return schema('"stops" must be a non-empty array');
  }

  if (raw.length > MAX_STOPS) {
    return schema(
      `"stops" must contain at most ${MAX_STOPS} stops, received ${raw.length}`,
    );
  }

  const stops: PlanStop[] = [];

  for (const [index, entry] of raw.entries()) {
    const where = `stops[${index}]`;

    if (!isRecord(entry)) {
      return schema(`${where} must be an object`);
    }

    const unknown = hasOnlyKeys(entry, STOP_KEYS);

    if (unknown !== null) {
      return schema(`${where}: unknown key "${unknown}"`);
    }

    if (!isRealDate(entry.date)) {
      return schema(`${where}.date must be a real date, YYYY-MM-DD`);
    }

    if (!isNonEmptyString(entry.place)) {
      return schema(`${where}.place must be a non-empty string`);
    }

    if (
      typeof entry.start !== 'string' ||
      parseClockTime(entry.start) === null
    ) {
      return schema(`${where}.start must be HH:MM`);
    }

    const start = parseClockTime(entry.start);

    if (start === null || start >= 1440) {
      return schema(`${where}.start must be before midnight`);
    }

    if (typeof entry.end !== 'string' || parseClockTime(entry.end) === null) {
      return schema(`${where}.end must be HH:MM`);
    }

    const end = parseClockTime(entry.end);

    if (end === null || end <= start) {
      return schema(`${where}.end must be after start`);
    }

    if (!Array.isArray(entry.items)) {
      // D-4 (M3-R4 audit): `items: []` is the documented way to say "nothing
      // chosen at this stop" (`travel-eval/eval.mjs` rejects only a non-list,
      // and the evaluator's message reads `[] when nothing is chosen`). An
      // empty list is a shape the rule layer answers with `NO_ITEM`; it is not
      // a schema error.
      return schema(
        `${where}.items must be an array, [] when nothing is chosen`,
      );
    }

    const items: PlanStopItem[] = [];

    for (const [itemIndex, rawItem] of entry.items.entries()) {
      const itemWhere = `${where}.items[${itemIndex}]`;

      if (!isRecord(rawItem)) {
        return schema(`${itemWhere} must be an object`);
      }

      const unknownItem = hasOnlyKeys(rawItem, ITEM_KEYS);

      if (unknownItem !== null) {
        return schema(`${itemWhere}: unknown key "${unknownItem}"`);
      }

      if (!isNonEmptyString(rawItem.item)) {
        return schema(`${itemWhere}.item must be a non-empty string`);
      }

      let qty = 1;

      if (rawItem.qty !== undefined) {
        if (
          typeof rawItem.qty !== 'number' ||
          !Number.isSafeInteger(rawItem.qty) ||
          rawItem.qty < 1
        ) {
          return schema(`${itemWhere}.qty must be a whole number >= 1`);
        }

        qty = rawItem.qty;
      }

      let forMembers: string[] | null = null;

      if (rawItem.for !== undefined) {
        if (
          !Array.isArray(rawItem.for) ||
          rawItem.for.length === 0 ||
          !rawItem.for.every(isNonEmptyString)
        ) {
          return schema(
            `${itemWhere}.for must be a non-empty list of member ids`,
          );
        }

        if (new Set(rawItem.for).size !== rawItem.for.length) {
          return schema(`${itemWhere}.for must not contain duplicates`);
        }

        forMembers = [...rawItem.for];
      }

      items.push({ item: rawItem.item, qty, for: forMembers });
    }

    stops.push({
      date: entry.date,
      place: entry.place,
      start: entry.start,
      end: entry.end,
      items,
    });
  }

  return { ok: true, value: stops };
}
