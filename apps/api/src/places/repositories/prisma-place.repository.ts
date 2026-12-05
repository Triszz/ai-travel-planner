import type { Prisma } from '../../generated/prisma/client.js';
import type { MenuItem, Place, PlaceSource } from '../domain/place.js';
import type { OpeningPeriod, OpeningHours } from '../domain/opening-hours.js';
import { WEEKDAYS } from '../domain/opening-hours.js';
import type { PrismaClientSource } from './prisma-client.js';
import type {
  PlaceRepository,
  PlaceSearchFilters,
  PlaceSearchResult,
  PlaceWithMenu,
} from './place.repository.js';

/** The default number of records a search returns. */
export const DEFAULT_SEARCH_LIMIT = 50;

/** The largest number of records a search may return. */
export const MAX_SEARCH_LIMIT = 200;

/** The number of minutes in a calendar day. */
const MINUTES_PER_DAY = 1440;

/** A place row with its relations. */
export type PlaceRow = Prisma.PlaceGetPayload<{
  include: { openingPeriods: true; menuItems: true };
}>;

function parseSources(value: Prisma.JsonValue): PlaceSource[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return [];
    }

    const record = entry as Record<string, Prisma.JsonValue>;

    if (typeof record.url !== 'string') {
      return [];
    }

    const covers = Array.isArray(record.covers)
      ? record.covers.filter(
          (cover): cover is string => typeof cover === 'string',
        )
      : [];

    return [{ url: record.url, covers }];
  });
}

/**
 * Rebuilds the normalized opening hours from the stored period rows.
 *
 * A place without any period row has no usable opening hours, which is
 * represented by `null` and never by a defaulted schedule.
 */
export function toOpeningHours(
  periods: readonly {
    weekday: number;
    startMinute: number;
    endMinute: number;
  }[],
): OpeningHours | null {
  if (periods.length === 0) {
    return null;
  }

  const byWeekday = new Map<number, OpeningPeriod[]>();

  for (const period of periods) {
    const existing = byWeekday.get(period.weekday) ?? [];

    existing.push({
      startMinute: period.startMinute,
      endMinute: period.endMinute,
    });

    byWeekday.set(period.weekday, existing);
  }

  const hours = {} as Record<(typeof WEEKDAYS)[number], OpeningPeriod[]>;

  for (const weekday of WEEKDAYS) {
    const weekdayNumber = WEEKDAYS.indexOf(weekday);
    const dayPeriods = byWeekday.get(weekdayNumber) ?? [];

    hours[weekday] = [...dayPeriods].sort(
      (left, right) => left.startMinute - right.startMinute,
    );
  }

  return hours;
}

/** Maps a database row to the domain model. */
export function toDomainPlace(row: PlaceRow): PlaceWithMenu {
  return {
    id: row.id,
    name: row.name,
    nameEn: row.nameEn,
    category: row.category as Place['category'],
    categoryVi: row.categoryVi,
    district: row.district,
    address: row.address,
    lat: row.lat,
    lon: row.lon,
    coordPrecision: row.coordPrecision as Place['coordPrecision'],
    description: row.description,
    indoorOutdoor: row.indoorOutdoor as Place['indoorOutdoor'],
    ticketPriceVnd: row.ticketPriceVnd,
    priceLevel: row.priceLevel,
    typicalDurationMin: row.typicalDurationMin,
    openingHours: toOpeningHours(row.openingPeriods),
    openingHoursNote: row.openingHoursNote,
    interests: row.interests,
    sources: parseSources(row.sources),
    menuItems: row.menuItems.map((item): MenuItem => ({
      itemId: item.itemId,
      placeId: item.placeId,
      name: item.name,
      kind: item.kind as MenuItem['kind'],
      priceVnd: item.priceVnd,
    })),
  };
}

/**
 * The PostgreSQL implementation of {@link PlaceRepository}.
 *
 * The category, district, price level and eligibility filters are applied in
 * SQL. The opening status is narrowed in SQL by a deliberately **broad**
 * condition, and the exact open/closed decision is then taken by the domain
 * layer, which owns the rule. The SQL condition is therefore a superset of
 * the places that can be open and can never exclude a place that is genuinely
 * open.
 */
export class PrismaPlaceRepository implements PlaceRepository {
  constructor(private readonly prisma: PrismaClientSource) {}

  private buildWhere(filters: PlaceSearchFilters): Prisma.PlaceWhereInput {
    const where: Prisma.PlaceWhereInput = {
      // Candidate eligibility, expressed in SQL:
      // - a usable ticket price,
      // - at least one opening period,
      // - at least one menu item.
      ticketPriceVnd: { gte: 0 },
      priceLevel: { gte: 1, lte: 4 },
      openingPeriods: { some: {} },
      menuItems: { some: {} },
    };

    if (filters.category !== undefined) {
      where.category = filters.category;
    }

    if (filters.district !== undefined) {
      where.district = filters.district;
    }

    if (
      filters.minPriceLevel !== undefined &&
      filters.maxPriceLevel !== undefined
    ) {
      where.priceLevel = {
        gte: filters.minPriceLevel,
        lte: filters.maxPriceLevel,
      };
    } else if (filters.minPriceLevel !== undefined) {
      where.priceLevel = { gte: filters.minPriceLevel, lte: 4 };
    } else if (filters.maxPriceLevel !== undefined) {
      where.priceLevel = { gte: 1, lte: filters.maxPriceLevel };
    }

    if (filters.weekday !== undefined && filters.minute !== undefined) {
      const previousWeekday = (filters.weekday + 6) % 7;

      // A broad superset of the places that can be open, expressed as the
      // union of the two ways a place can be open at that moment:
      //
      // 1. a period that starts on the selected weekday at or before the
      //    requested time, or
      // 2. an overnight period that started on the previous weekday and
      //    continues past midnight (its end is measured from the start of the
      //    selected weekday, so it must be greater than 1440 + the time).
      //
      // The exact decision is taken by the domain layer afterwards.
      where.OR = [
        {
          openingPeriods: {
            some: {
              weekday: filters.weekday,
              startMinute: { lte: filters.minute },
            },
          },
        },
        {
          openingPeriods: {
            some: {
              weekday: previousWeekday,
              endMinute: { gt: MINUTES_PER_DAY + filters.minute },
            },
          },
        },
      ];
    }

    return where;
  }

  async search(filters: PlaceSearchFilters): Promise<PlaceSearchResult> {
    const limit = Math.min(
      Math.max(filters.limit ?? DEFAULT_SEARCH_LIMIT, 1),
      MAX_SEARCH_LIMIT,
    );
    const offset = Math.max(filters.offset ?? 0, 0);

    // The query deliberately does not paginate. The domain layer still has to
    // reject the ineligible and the closed places, and a SQL-side limit would
    // cut the page short before that happens. The dataset holds 150 places, so
    // the whole candidate set is small enough to read in one query.
    const rows = await this.prisma().place.findMany({
      where: this.buildWhere(filters),
      include: { openingPeriods: true, menuItems: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    const items = rows.map((row) => toDomainPlace(row));

    return {
      items,
      total: items.length,
      limit,
      offset,
    };
  }

  async findById(placeId: string): Promise<PlaceWithMenu | null> {
    const row = await this.prisma().place.findUnique({
      where: { id: placeId },
      include: { openingPeriods: true, menuItems: true },
    });

    if (row === null) {
      return null;
    }

    return toDomainPlace(row);
  }
}

/**
 * The PostgreSQL implementation of the menu item repository.
 */
export class PrismaMenuItemRepository {
  constructor(private readonly prisma: PrismaClientSource) {}

  async findByPlaceId(placeId: string): Promise<readonly MenuItem[]> {
    const rows = await this.prisma().menuItem.findMany({
      where: { placeId },
      orderBy: { itemId: 'asc' },
    });

    return rows.map((row): MenuItem => ({
      itemId: row.itemId,
      placeId: row.placeId,
      name: row.name,
      kind: row.kind as MenuItem['kind'],
      priceVnd: row.priceVnd,
    }));
  }
}
