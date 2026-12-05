import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { isEligiblePlace } from './domain/place-eligibility.js';
import {
  findNextClosing,
  isOpenAt,
  parseClockTime,
  weekdayToNumber,
} from './domain/opening-hours.js';
import {
  MAX_PRICE_LEVEL,
  MIN_PRICE_LEVEL,
  PLACE_CATEGORIES,
  PLACE_DISTRICTS,
} from './domain/place.js';
import type {
  PlaceSearchFilters,
  PlaceSearchResult,
  PlaceWithMenu,
} from './repositories/place.repository.js';
import type { PlaceRepository } from './repositories/place.repository.js';

/** The default number of records a search returns. */
export const DEFAULT_LIMIT = 50;

/** The largest number of records a search may return. */
export const MAX_LIMIT = 200;

/** The raw query parameters accepted by the search endpoint. */
export interface PlaceSearchQuery {
  readonly category?: string | undefined;
  readonly district?: string | undefined;
  readonly weekday?: string | undefined;
  readonly time?: string | undefined;
  readonly priceLevel?: string | undefined;
  readonly limit?: string | undefined;
  readonly offset?: string | undefined;
}

/** The opening status of a place at a given weekday and time. */
export interface OpeningStatus {
  /** Whether the place is open at the requested weekday and time. */
  readonly open: boolean;
  /** The weekday key that was evaluated, for example `mon`. */
  readonly weekday: string;
  /** The local time that was evaluated, for example `10:00`. */
  readonly time: string;
  /** The minute of the day the place closes, when it is open. */
  readonly closesAtMinute: number | null;
}

function invalidQuery(
  detail: string,
  extensions?: Record<string, unknown>,
): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-search-filter',
    code: 'INVALID_SEARCH_FILTER',
    title: 'Bad Request',
    detail,
    ...(extensions ? { extensions } : {}),
  });
}

/**
 * Validates and normalizes the raw query parameters of a place search.
 *
 * Every value is checked against an allow-list or a strict format. An
 * arbitrary string is never passed on to the database.
 */
export function parseSearchQuery(query: PlaceSearchQuery): PlaceSearchFilters {
  const filters: {
    category?: string;
    district?: string;
    weekday?: number;
    minute?: number;
    minPriceLevel?: number;
    maxPriceLevel?: number;
    limit?: number;
    offset?: number;
  } = {};

  if (query.category !== undefined && query.category !== '') {
    if (!(PLACE_CATEGORIES as readonly string[]).includes(query.category)) {
      throw invalidQuery(
        `The category filter must be one of: ${PLACE_CATEGORIES.join(', ')}.`,
        { parameter: 'category' },
      );
    }

    filters.category = query.category;
  }

  if (query.district !== undefined && query.district !== '') {
    if (!(PLACE_DISTRICTS as readonly string[]).includes(query.district)) {
      throw invalidQuery(
        `The district filter must be one of: ${PLACE_DISTRICTS.join(', ')}.`,
        { parameter: 'district' },
      );
    }

    filters.district = query.district;
  }

  if (query.weekday !== undefined && query.weekday !== '') {
    const weekday = weekdayToNumber(query.weekday);

    if (weekday === null) {
      throw invalidQuery(
        'The weekday filter must be one of: mon, tue, wed, thu, fri, sat, sun.',
        { parameter: 'weekday' },
      );
    }

    filters.weekday = weekday;
  }

  if (query.time !== undefined && query.time !== '') {
    const minute = parseClockTime(query.time);

    if (minute === null || minute >= 1440) {
      throw invalidQuery(
        'The time filter must be a clock time between 00:00 and 23:59.',
        { parameter: 'time' },
      );
    }

    filters.minute = minute;
  }

  if (query.priceLevel !== undefined && query.priceLevel !== '') {
    const priceLevel = Number(query.priceLevel);

    if (
      !Number.isInteger(priceLevel) ||
      priceLevel < MIN_PRICE_LEVEL ||
      priceLevel > MAX_PRICE_LEVEL
    ) {
      throw invalidQuery(
        `The priceLevel filter must be an integer between ${MIN_PRICE_LEVEL} and ${MAX_PRICE_LEVEL}.`,
        { parameter: 'priceLevel' },
      );
    }

    filters.minPriceLevel = priceLevel;
    filters.maxPriceLevel = priceLevel;
  }

  if (query.limit !== undefined && query.limit !== '') {
    const limit = Number(query.limit);

    if (!Number.isInteger(limit) || limit < 1) {
      throw invalidQuery('The limit parameter must be a positive integer.', {
        parameter: 'limit',
      });
    }

    filters.limit = Math.min(limit, MAX_LIMIT);
  }

  if (query.offset !== undefined && query.offset !== '') {
    const offset = Number(query.offset);

    if (!Number.isInteger(offset) || offset < 0) {
      throw invalidQuery(
        'The offset parameter must be a non-negative integer.',
        {
          parameter: 'offset',
        },
      );
    }

    filters.offset = offset;
  }

  return filters;
}

/** Formats a minute of the day as a `HH:MM` clock time. */
export function formatMinute(minute: number): string {
  const hours = Math.floor(minute / 60);
  const minutes = minute % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * The service that answers a place search.
 *
 * The repository applies the coarse filters in SQL; the service applies the
 * rules that the domain owns: candidate eligibility and the exact opening
 * status. Both are applied here so that a place can never reach the client
 * without having been checked.
 */
export class PlacesService {
  constructor(private readonly placeRepository: PlaceRepository) {}

  /**
   * Searches places.
   *
   * The repository narrows the candidates with the coarse filters. The service
   * then applies the rules the domain owns: candidate eligibility and the
   * exact opening status. Pagination is applied last, so that a page is never
   * short because a candidate was rejected.
   */
  async search(filters: PlaceSearchFilters): Promise<PlaceSearchResult> {
    const result = await this.placeRepository.search(filters);

    const eligible = result.items.filter((place) =>
      isEligiblePlace(place, place.menuItems),
    );

    const matching = this.applyOpeningStatus(eligible, filters);

    const offset = filters.offset ?? 0;
    const limit = filters.limit ?? matching.length;

    return {
      items: matching.slice(offset, offset + limit),
      total: matching.length,
      limit,
      offset,
    };
  }

  /** Finds a place by its id, together with its menu items. */
  async findById(placeId: string): Promise<PlaceWithMenu | null> {
    return this.placeRepository.findById(placeId);
  }

  /**
   * Applies the exact opening status to the search results.
   *
   * When a weekday or a time is missing, the status is not evaluated: showing
   * an opening status for an unspecified moment would be misleading.
   */
  private applyOpeningStatus(
    places: readonly PlaceWithMenu[],
    filters: PlaceSearchFilters,
  ): PlaceWithMenu[] {
    if (filters.weekday === undefined || filters.minute === undefined) {
      return [...places];
    }

    return places
      .filter((place) => {
        if (place.openingHours === null) {
          return false;
        }

        return isOpenAt(place.openingHours, filters.weekday!, filters.minute!);
      })
      .map((place) => ({
        ...place,
        openingStatus: this.describeOpeningStatus(
          place,
          filters.weekday!,
          filters.minute!,
        ),
      }));
  }

  /** Describes the opening status of a place at a weekday and time. */
  describeOpeningStatus(
    place: PlaceWithMenu,
    weekday: number,
    minute: number,
  ): OpeningStatus {
    const closesAtMinute =
      place.openingHours === null
        ? null
        : findNextClosing(place.openingHours, weekday, minute);

    return {
      open: closesAtMinute !== null,
      weekday: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][weekday] ?? '',
      time: formatMinute(minute),
      closesAtMinute,
    };
  }
}
