import type { OpeningHours } from '../domain/opening-hours.js';
import {
  buildOpeningHours,
  findOverlappingPeriods,
} from '../domain/opening-hours.js';
import type {
  CoordPrecision,
  IndoorOutdoor,
  MenuItem,
  MenuItemKind,
  Place,
  PlaceCategory,
  PlaceSource,
} from '../domain/place.js';
import {
  COORD_PRECISION_VALUES,
  INDOOR_OUTDOOR_VALUES,
  MAX_PRICE_LEVEL,
  MENU_ITEM_KINDS,
  MIN_PRICE_LEVEL,
  PLACE_CATEGORIES,
  PLACE_DISTRICTS,
} from '../domain/place.js';

/**
 * Strict parser for the shared dataset.
 *
 * The parser never repairs or defaults a record. Every deviation from the
 * documented shape raises a {@link DatasetValidationError} that names the
 * offending record and field, so a broken export fails loudly instead of being
 * silently skipped.
 */

/** Raised when the source dataset does not match the documented shape. */
export class DatasetValidationError extends Error {
  readonly recordId: string;
  readonly field: string;

  constructor(recordId: string, field: string, message: string) {
    super(`${recordId}.${field}: ${message}`);

    this.name = 'DatasetValidationError';
    this.recordId = recordId;
    this.field = field;
  }
}

/** A place that passed validation, with its opening hours still normalized. */
export interface ParsedPlace extends Omit<Place, 'openingHours'> {
  readonly openingHours: OpeningHours | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
): string {
  const value = record[field];

  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DatasetValidationError(
      recordId,
      field,
      'must be a non-empty string',
    );
  }

  return value;
}

function requireOptionalString(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
): string | null {
  const value = record[field];

  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new DatasetValidationError(
      recordId,
      field,
      'must be a string or null',
    );
  }

  return value;
}

function requireInteger(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
  minimum: number,
): number {
  const value = record[field];

  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DatasetValidationError(recordId, field, 'must be an integer');
  }

  if (value < minimum) {
    throw new DatasetValidationError(
      recordId,
      field,
      `must be greater than or equal to ${minimum}`,
    );
  }

  return value;
}

function requireNumber(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
): number {
  const value = record[field];

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DatasetValidationError(recordId, field, 'must be a number');
  }

  return value;
}

function requireEnum<T extends string>(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
  allowed: readonly T[],
): T {
  const value = requireString(record, field, recordId);

  if (!(allowed as readonly string[]).includes(value)) {
    throw new DatasetValidationError(
      recordId,
      field,
      `must be one of: ${allowed.join(', ')}`,
    );
  }

  return value as T;
}

function requireStringArray(
  record: Record<string, unknown>,
  field: string,
  recordId: string,
): string[] {
  const value = record[field];

  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new DatasetValidationError(
      recordId,
      field,
      'must be an array of strings',
    );
  }

  return value as string[];
}

function parseSources(
  record: Record<string, unknown>,
  recordId: string,
): PlaceSource[] {
  const value = record.sources;

  if (!Array.isArray(value) || value.length === 0) {
    throw new DatasetValidationError(
      recordId,
      'sources',
      'must be a non-empty array',
    );
  }

  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new DatasetValidationError(
        recordId,
        `sources[${index}]`,
        'must be an object',
      );
    }

    const url = requireString(entry, 'url', `${recordId}.sources[${index}]`);
    const covers = requireStringArray(
      entry,
      'covers',
      `${recordId}.sources[${index}]`,
    );

    return { url, covers };
  });
}

/**
 * Parses and validates a single place record.
 *
 * A place whose opening hours are unusable is **not** rejected: it is imported
 * with `openingHours = null` and is later excluded from the search results by
 * the eligibility rule. Every other missing or malformed field is an error,
 * because those fields have no safe interpretation.
 */
export function parsePlace(raw: unknown, index: number): ParsedPlace {
  const fallbackId = `places[${index}]`;

  if (!isRecord(raw)) {
    throw new DatasetValidationError(fallbackId, 'record', 'must be an object');
  }

  const id = requireString(raw, 'id', fallbackId);

  if (!/^p\d{3}$/.test(id)) {
    throw new DatasetValidationError(id, 'id', 'must match the pattern pNNN');
  }

  const category = requireEnum<PlaceCategory>(
    raw,
    'category',
    id,
    PLACE_CATEGORIES,
  );
  const district = requireString(raw, 'district', id);

  if (!(PLACE_DISTRICTS as readonly string[]).includes(district)) {
    throw new DatasetValidationError(
      id,
      'district',
      `must be one of: ${PLACE_DISTRICTS.join(', ')}`,
    );
  }

  const indoorOutdoor = requireEnum<IndoorOutdoor>(
    raw,
    'indoor_outdoor',
    id,
    INDOOR_OUTDOOR_VALUES,
  );
  const coordPrecision = requireEnum<CoordPrecision>(
    raw,
    'coord_precision',
    id,
    COORD_PRECISION_VALUES,
  );

  const priceLevel = requireInteger(raw, 'price_level', id, MIN_PRICE_LEVEL);

  if (priceLevel > MAX_PRICE_LEVEL) {
    throw new DatasetValidationError(
      id,
      'price_level',
      `must be less than or equal to ${MAX_PRICE_LEVEL}`,
    );
  }

  const openingHours = buildOpeningHours(raw.opening_hours);

  if (openingHours !== null) {
    const overlaps = findOverlappingPeriods(openingHours);

    if (overlaps.length > 0) {
      const overlap = overlaps[0]!;

      throw new DatasetValidationError(
        id,
        `opening_hours.${overlap.weekday}`,
        `the opening periods overlap: ${overlap.first[0]}-${overlap.first[1]} and ${overlap.second[0]}-${overlap.second[1]}`,
      );
    }
  }

  return {
    id,
    name: requireString(raw, 'name', id),
    nameEn: requireOptionalString(raw, 'name_en', id),
    category,
    categoryVi: requireString(raw, 'category_vi', id),
    district,
    address: requireString(raw, 'address', id),
    lat: requireNumber(raw, 'lat', id),
    lon: requireNumber(raw, 'lon', id),
    coordPrecision,
    description: requireString(raw, 'description', id),
    indoorOutdoor,
    ticketPriceVnd: requireInteger(raw, 'ticket_price_vnd', id, 0),
    priceLevel,
    typicalDurationMin: requireInteger(raw, 'typical_duration_min', id, 0),
    openingHours,
    openingHoursNote: requireOptionalString(raw, 'opening_hours_note', id),
    interests: requireStringArray(raw, 'interests', id),
    sources: parseSources(raw, id),
  };
}

/**
 * Parses and validates a single menu item record.
 */
export function parseMenuItem(raw: unknown, index: number): MenuItem {
  const fallbackId = `menu_items[${index}]`;

  if (!isRecord(raw)) {
    throw new DatasetValidationError(fallbackId, 'record', 'must be an object');
  }

  const itemId = requireString(raw, 'item_id', fallbackId);
  const placeId = requireString(raw, 'place_id', itemId);

  return {
    itemId,
    placeId,
    name: requireString(raw, 'name', itemId),
    kind: requireEnum<MenuItemKind>(raw, 'kind', itemId, MENU_ITEM_KINDS),
    priceVnd: requireInteger(raw, 'price_vnd', itemId, 0),
  };
}

/** The parsed content of the shared dataset. */
export interface ParsedDataset {
  readonly places: readonly ParsedPlace[];
  readonly menuItems: readonly MenuItem[];
}

/**
 * Parses the raw content of `places.json` and `menu_items.json`.
 *
 * @throws {DatasetValidationError} when a record is malformed, duplicated, or
 * references a place that does not exist.
 */
export function parseDataset(
  rawPlaces: unknown,
  rawMenuItems: unknown,
): ParsedDataset {
  if (!Array.isArray(rawPlaces)) {
    throw new DatasetValidationError('places', 'root', 'must be an array');
  }

  if (!Array.isArray(rawMenuItems)) {
    throw new DatasetValidationError('menu_items', 'root', 'must be an array');
  }

  const places = rawPlaces.map((raw, index) => parsePlace(raw, index));
  const menuItems = rawMenuItems.map((raw, index) => parseMenuItem(raw, index));

  const placeIds = new Set<string>();

  for (const place of places) {
    if (placeIds.has(place.id)) {
      throw new DatasetValidationError(place.id, 'id', 'is duplicated');
    }

    placeIds.add(place.id);
  }

  const itemIds = new Set<string>();

  for (const item of menuItems) {
    if (itemIds.has(item.itemId)) {
      throw new DatasetValidationError(item.itemId, 'item_id', 'is duplicated');
    }

    itemIds.add(item.itemId);

    if (!placeIds.has(item.placeId)) {
      throw new DatasetValidationError(
        item.itemId,
        'place_id',
        `references the unknown place "${item.placeId}"`,
      );
    }
  }

  for (const place of places) {
    if (place.priceLevel > MAX_PRICE_LEVEL) {
      throw new DatasetValidationError(
        place.id,
        'price_level',
        `must be less than or equal to ${MAX_PRICE_LEVEL}`,
      );
    }
  }

  return { places, menuItems };
}
