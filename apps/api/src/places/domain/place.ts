import type { OpeningHours } from './opening-hours.js';
import type { PlacePhoto } from './place-photo.js';

/** The category taxonomy published by the shared dataset. */
export const PLACE_CATEGORIES = [
  'art_culture',
  'cafe',
  'entertainment',
  'landmark',
  'market',
  'museum',
  'nightlife',
  'park_nature',
  'religious_site',
  'restaurant',
  'shopping_mall',
  'street_food',
] as const;

export type PlaceCategory = (typeof PLACE_CATEGORIES)[number];

/**
 * The district names published by the shared dataset.
 *
 * The dataset uses the old district names (before the 2025 reorganisation),
 * because the users and the sources still call the places that way.
 */
export const PLACE_DISTRICTS = [
  'Bình Thạnh',
  'Bình Tân',
  'Cần Giờ',
  'Củ Chi',
  'Gò Vấp',
  'Phú Nhuận',
  'Quận 1',
  'Quận 10',
  'Quận 11',
  'Quận 3',
  'Quận 4',
  'Quận 5',
  'Quận 6',
  'Quận 7',
  'Quận 8',
  'Thủ Đức',
  'Thủ Đức (Quận 2)',
  'Thủ Đức (Quận 9)',
  'Tân Bình',
  'Tân Phú',
] as const;

export type PlaceDistrict = (typeof PLACE_DISTRICTS)[number];

/** The menu item kinds published by the shared dataset. */
export const MENU_ITEM_KINDS = ['ticket', 'food', 'drink', 'service'] as const;

export type MenuItemKind = (typeof MENU_ITEM_KINDS)[number];

/** Whether a place is indoors or outdoors. */
export const INDOOR_OUTDOOR_VALUES = ['indoor', 'outdoor'] as const;

export type IndoorOutdoor = (typeof INDOOR_OUTDOOR_VALUES)[number];

/** How precisely the coordinates of a place are known. */
export const COORD_PRECISION_VALUES = ['poi', 'street'] as const;

export type CoordPrecision = (typeof COORD_PRECISION_VALUES)[number];

/** The lowest and highest valid price level. */
export const MIN_PRICE_LEVEL = 1;
export const MAX_PRICE_LEVEL = 4;

/** A source that the dataset used to collect the information of a place. */
export interface PlaceSource {
  readonly url: string;
  readonly covers: readonly string[];
}

/** A place, as stored by the application. */
export interface Place {
  readonly id: string;
  readonly name: string;
  readonly nameEn: string | null;
  readonly category: PlaceCategory;
  readonly categoryVi: string;
  readonly district: string;
  readonly address: string;
  readonly lat: number;
  readonly lon: number;
  readonly coordPrecision: CoordPrecision;
  readonly description: string;
  readonly indoorOutdoor: IndoorOutdoor;
  /** Adult ticket price in VND. An integer, never a floating point value. */
  readonly ticketPriceVnd: number;
  /** Spending level from 1 (cheapest) to 4 (most expensive). */
  readonly priceLevel: number;
  readonly typicalDurationMin: number;
  /**
   * The normalized opening hours. `null` when the source data does not
   * describe usable opening hours; missing data is never defaulted.
   */
  readonly openingHours: OpeningHours | null;
  readonly openingHoursNote: string | null;
  /**
   * Photographs of this place, only when the source dataset records a
   * trustworthy public file page. Empty when no safe source exists. The photo
   * index decorates places after parsing, so parsers and fixtures may omit it.
   */
  readonly photos?: readonly PlacePhoto[];
  readonly interests: readonly string[];
  readonly sources: readonly PlaceSource[];
}

/** A ticket, dish, drink or service offered by a place. */
export interface MenuItem {
  readonly itemId: string;
  readonly placeId: string;
  readonly name: string;
  readonly kind: MenuItemKind;
  /** Integer VND. */
  readonly priceVnd: number;
}

/** The opening periods of a place, in the normalized database representation. */
export interface PlaceOpeningPeriod {
  readonly placeId: string;
  /** ISO weekday number, 0 = Monday .. 6 = Sunday. */
  readonly weekday: number;
  readonly startMinute: number;
  readonly endMinute: number;
}
