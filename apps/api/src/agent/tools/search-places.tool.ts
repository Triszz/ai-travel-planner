import {
  MAX_PRICE_LEVEL,
  MIN_PRICE_LEVEL,
  PLACE_CATEGORIES,
  PLACE_DISTRICTS,
} from '../../places/domain/place.js';
import { parseClockTime } from '../../places/domain/opening-hours.js';
import type {
  PlaceRepository,
  PlaceSearchFilters,
  PlaceWithMenu,
} from '../../places/repositories/place.repository.js';
import { PlacesService } from '../../places/places.service.js';
import { parseToolArguments } from '../domain/tool-arguments.js';
import { defineTool, fail, ok, type ToolResult } from './tool.js';

/**
 * `search_places`: the checked places, filtered.
 *
 * The tool delegates to `PlacesService`, which already applies candidate
 * eligibility (P4) and the exact opening status, including every opening
 * period of a day. This tool adds no second data-access path and no second
 * eligibility rule.
 *
 * The model supplies filters only. It never supplies identity.
 */

const INDOOR_OUTDOOR = ['indoor', 'outdoor'] as const;

const ARGUMENTS = {
  type: { kind: 'enum', required: false, values: PLACE_CATEGORIES },
  district: { kind: 'enum', required: false, values: PLACE_DISTRICTS },
  setting: { kind: 'enum', required: false, values: INDOOR_OUTDOOR },
  date: { kind: 'string', required: false },
  time: { kind: 'string', required: false },
  priceLevel: {
    kind: 'integer',
    required: false,
    min: MIN_PRICE_LEVEL,
    max: MAX_PRICE_LEVEL,
  },
} as const;

export interface PlaceSummary {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly district: string;
  readonly setting: string;
  readonly priceLevel: number;
  readonly ticketPriceVnd: number;
  /**
   * Whether the place is open at the requested date and time.
   *
   * Always present. `null` means the question was not answerable because the
   * search carried no date and time, which is different from `false`
   * ("known to be closed"). A missing status is never rendered as `false`.
   */
  readonly open: boolean | null;
}

export interface SearchPlacesData {
  readonly items: readonly PlaceSummary[];
  readonly total: number;
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/** The ISO weekday of a `YYYY-MM-DD` date, 0 = Monday. */
function weekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();

  return (day + 6) % 7;
}

function summarize(place: PlaceWithMenu, open: boolean | null): PlaceSummary {
  return {
    id: place.id,
    name: place.name,
    type: place.category,
    district: place.district,
    setting: place.indoorOutdoor,
    priceLevel: place.priceLevel,
    ticketPriceVnd: place.ticketPriceVnd,
    open,
  };
}

export function searchPlacesTool(repository: PlaceRepository) {
  const service = new PlacesService(repository);

  return defineTool({
    name: 'search_places',
    description:
      'Searches places that are open and bookable. Filters compose: type, district, setting, and an opening date and time. The optional "time" is a 24-hour clock time as HH:MM (for example 14:30), with no seconds and no other format: it is only meaningful together with "date". Only places with valid hours, a ticket price and a menu are returned.',
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      const parsed = parseToolArguments(raw, ARGUMENTS);

      if (!parsed.ok) {
        return parsed;
      }

      const { date, time } = parsed.value;

      if (date !== undefined && !isRealDate(date as string)) {
        return {
          ok: false as const,
          code: 'INVALID_ARGUMENTS' as const,
          message: '"date" must be a real date, YYYY-MM-DD',
        };
      }

      if (time !== undefined) {
        const minute = parseClockTime(time as string);

        if (minute === null || minute >= 1440) {
          return {
            ok: false as const,
            code: 'INVALID_ARGUMENTS' as const,
            message: '"time" must be a clock time between 00:00 and 23:59',
          };
        }
      }

      return parsed;
    },
    async execute(
      parsed: {
        type?: string;
        district?: string;
        setting?: string;
        date?: string;
        time?: string;
        priceLevel?: number;
      },
      _context,
    ): Promise<ToolResult<SearchPlacesData>> {
      const filters: PlaceSearchFilters = {
        ...(parsed.type === undefined ? {} : { category: parsed.type }),
        ...(parsed.district === undefined ? {} : { district: parsed.district }),
        ...(parsed.priceLevel === undefined
          ? {}
          : {
              minPriceLevel: parsed.priceLevel,
              maxPriceLevel: parsed.priceLevel,
            }),
        ...(parsed.date === undefined || parsed.time === undefined
          ? {}
          : {
              weekday: weekdayOf(parsed.date),
              minute: parseClockTime(parsed.time) ?? 0,
            }),
      };

      let result;

      try {
        result = await service.search(filters);
      } catch {
        return fail('NO_DATA', 'The place data is not available.');
      }

      const items = result.items
        .filter((place) =>
          parsed.setting === undefined
            ? true
            : place.indoorOutdoor === parsed.setting,
        )
        .map((place) =>
          summarize(
            place,
            filters.weekday === undefined || filters.minute === undefined
              ? null
              : (place.openingStatus?.open ?? null),
          ),
        )
        .sort((left, right) =>
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
        );

      return ok({ items, total: items.length });
    },
  });
}
