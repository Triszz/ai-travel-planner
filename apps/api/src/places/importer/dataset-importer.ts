import type { MenuItem, Place, PlaceOpeningPeriod } from '../domain/place.js';
import { weekdayToNumber } from '../domain/opening-hours.js';

/**
 * The storage contract the importer depends on.
 *
 * Keeping it an interface (instead of using Prisma directly) lets the importer
 * be unit tested without a database and keeps the write order explicit.
 */
export interface ImportTarget {
  /** The places that already exist, keyed by their source id. */
  listPlaces(): Promise<readonly Place[]>;

  /** The menu items that already exist, keyed by their source id. */
  listMenuItems(): Promise<readonly MenuItem[]>;

  /**
   * Applies the given content to the store.
   *
   * The implementation MUST be atomic: either all places, opening periods and
   * menu items are written, or nothing is changed. It MUST be idempotent:
   * applying the same content twice must not create a duplicate.
   */
  applyDataset(input: {
    readonly places: readonly Place[];
    readonly openingPeriods: readonly PlaceOpeningPeriod[];
    readonly menuItems: readonly MenuItem[];
  }): Promise<void>;
}

/** The number of records that were inserted, updated, left untouched or removed. */
export interface ImportReport {
  readonly places: {
    readonly inserted: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly deleted: number;
  };
  readonly menuItems: {
    readonly inserted: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly deleted: number;
  };
  readonly openingPeriods: {
    readonly inserted: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly deleted: number;
  };
  readonly totalPlaces: number;
  readonly totalMenuItems: number;
}

/** The result of a completed import. */
export interface ImportResult {
  readonly report: ImportReport;
}

/**
 * Flattens the opening hours of a place into the normalized period rows that
 * are stored in the database.
 */
export function toOpeningPeriods(place: Place): PlaceOpeningPeriod[] {
  const hours = place.openingHours;

  if (hours === null) {
    return [];
  }

  const periods: PlaceOpeningPeriod[] = [];

  for (const [weekday, dayPeriods] of Object.entries(hours)) {
    const weekdayNumber = weekdayToNumber(weekday);

    if (weekdayNumber === null) {
      continue;
    }

    for (const period of dayPeriods) {
      periods.push({
        placeId: place.id,
        weekday: weekdayNumber,
        startMinute: period.startMinute,
        endMinute: period.endMinute,
      });
    }
  }

  return periods.sort(
    (left, right) =>
      left.placeId.localeCompare(right.placeId) ||
      left.weekday - right.weekday ||
      left.startMinute - right.startMinute ||
      left.endMinute - right.endMinute,
  );
}

function samePlace(left: Place, right: Place): boolean {
  return (
    left.name === right.name &&
    left.nameEn === right.nameEn &&
    left.category === right.category &&
    left.categoryVi === right.categoryVi &&
    left.district === right.district &&
    left.address === right.address &&
    left.lat === right.lat &&
    left.lon === right.lon &&
    left.coordPrecision === right.coordPrecision &&
    left.description === right.description &&
    left.indoorOutdoor === right.indoorOutdoor &&
    left.ticketPriceVnd === right.ticketPriceVnd &&
    left.priceLevel === right.priceLevel &&
    left.typicalDurationMin === right.typicalDurationMin &&
    left.openingHoursNote === right.openingHoursNote &&
    JSON.stringify(left.interests) === JSON.stringify(right.interests) &&
    JSON.stringify(left.sources) === JSON.stringify(right.sources) &&
    JSON.stringify(left.openingHours) === JSON.stringify(right.openingHours)
  );
}

function sameMenuItem(left: MenuItem, right: MenuItem): boolean {
  return (
    left.placeId === right.placeId &&
    left.name === right.name &&
    left.kind === right.kind &&
    left.priceVnd === right.priceVnd
  );
}

function samePeriods(
  left: readonly PlaceOpeningPeriod[],
  right: readonly PlaceOpeningPeriod[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;

    if (
      a.placeId !== b.placeId ||
      a.weekday !== b.weekday ||
      a.startMinute !== b.startMinute ||
      a.endMinute !== b.endMinute
    ) {
      return false;
    }
  }

  return true;
}

/**
 * The identity of an opening period.
 *
 * A period is identified by the place it belongs to, the weekday it is
 * declared on and the minute it starts at. The closing minute is *not* part
 * of the identity, so a period whose closing time changed is reported as
 * `updated` rather than as a removal plus an insertion.
 */
function periodKey(period: PlaceOpeningPeriod): string {
  return `${period.placeId}|${period.weekday}|${period.startMinute}`;
}

/**
 * Counts how the opening periods changed.
 *
 * The counts are computed from the actual period records, never from the
 * number of places: a place may carry several periods.
 *
 * A period that is present before and after the import is `unchanged` when its
 * closing minute is the same and `updated` when the closing minute changed.
 * A period that only exists after the import is `inserted`; a period that only
 * existed before is `deleted`.
 */
function countOpeningPeriods(
  existing: readonly PlaceOpeningPeriod[],
  incoming: readonly PlaceOpeningPeriod[],
): {
  inserted: number;
  updated: number;
  unchanged: number;
  deleted: number;
} {
  const existingByKey = new Map<string, PlaceOpeningPeriod[]>();

  for (const period of existing) {
    const key = periodKey(period);
    const bucket = existingByKey.get(key) ?? [];

    bucket.push(period);
    existingByKey.set(key, bucket);
  }

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;

  for (const period of incoming) {
    const bucket = existingByKey.get(periodKey(period));

    if (bucket === undefined || bucket.length === 0) {
      inserted += 1;
      continue;
    }

    const previous = bucket.shift() as PlaceOpeningPeriod;

    if (previous.endMinute === period.endMinute) {
      unchanged += 1;
    } else {
      updated += 1;
    }
  }

  let deleted = 0;

  for (const bucket of existingByKey.values()) {
    deleted += bucket.length;
  }

  return { inserted, updated, unchanged, deleted };
}

/**
 * Counts how the menu items changed.
 *
 * A menu item is identified by its source id, so an item that is present
 * before and after the import is `unchanged` when its content is the same and
 * `updated` otherwise. An item that only exists after the import is
 * `inserted`; an item that only existed before is `deleted`.
 */
function countMenuItems(
  existing: readonly MenuItem[],
  incoming: readonly MenuItem[],
): {
  inserted: number;
  updated: number;
  unchanged: number;
  deleted: number;
} {
  const existingById = new Map(existing.map((item) => [item.itemId, item]));
  const incomingIds = new Set(incoming.map((item) => item.itemId));

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;

  for (const item of incoming) {
    const previous = existingById.get(item.itemId);

    if (previous === undefined) {
      inserted += 1;
      continue;
    }

    if (sameMenuItem(previous, item)) {
      unchanged += 1;
    } else {
      updated += 1;
    }
  }

  let deleted = 0;

  for (const item of existing) {
    if (!incomingIds.has(item.itemId)) {
      deleted += 1;
    }
  }

  return { inserted, updated, unchanged, deleted };
}

/**
 * Imports the dataset into the given target.
 *
 * The import is idempotent: running it again with the same dataset leaves the
 * store unchanged and reports every record as `unchanged`. Source ids are the
 * primary keys, so a record that changed in the dataset is updated in place
 * rather than duplicated.
 */
export async function importDataset(
  target: ImportTarget,
  dataset: {
    readonly places: readonly Place[];
    readonly menuItems: readonly MenuItem[];
  },
): Promise<ImportResult> {
  const existingPlaces = await target.listPlaces();
  const existingMenuItems = await target.listMenuItems();

  const existingPlacesById = new Map(
    existingPlaces.map((place) => [place.id, place]),
  );

  const incomingPeriodsByPlaceId = new Map<string, PlaceOpeningPeriod[]>();

  for (const place of dataset.places) {
    incomingPeriodsByPlaceId.set(place.id, toOpeningPeriods(place));
  }

  const existingPeriodsByPlaceId = new Map<string, PlaceOpeningPeriod[]>();

  for (const place of existingPlaces) {
    existingPeriodsByPlaceId.set(place.id, toOpeningPeriods(place));
  }

  let placesInserted = 0;
  let placesUpdated = 0;
  let placesUnchanged = 0;

  for (const place of dataset.places) {
    const existing = existingPlacesById.get(place.id);

    if (!existing) {
      placesInserted += 1;
      continue;
    }

    const periodsChanged = !samePeriods(
      existingPeriodsByPlaceId.get(place.id) ?? [],
      incomingPeriodsByPlaceId.get(place.id) ?? [],
    );

    if (samePlace(existing, place) && !periodsChanged) {
      placesUnchanged += 1;
    } else {
      placesUpdated += 1;
    }
  }

  const incomingPlaceIds = new Set(dataset.places.map((place) => place.id));

  let placesDeleted = 0;

  for (const place of existingPlaces) {
    if (!incomingPlaceIds.has(place.id)) {
      placesDeleted += 1;
    }
  }

  const menuItems = countMenuItems(existingMenuItems, dataset.menuItems);

  const allPeriods = [...incomingPeriodsByPlaceId.values()].flat();

  const existingPeriods = [...existingPeriodsByPlaceId.values()].flat();

  const openingPeriods = countOpeningPeriods(existingPeriods, allPeriods);

  await target.applyDataset({
    places: dataset.places,
    openingPeriods: allPeriods,
    menuItems: dataset.menuItems,
  });

  return {
    report: {
      places: {
        inserted: placesInserted,
        updated: placesUpdated,
        unchanged: placesUnchanged,
        deleted: placesDeleted,
      },
      menuItems,
      openingPeriods,
      totalPlaces: dataset.places.length,
      totalMenuItems: dataset.menuItems.length,
    },
  };
}
