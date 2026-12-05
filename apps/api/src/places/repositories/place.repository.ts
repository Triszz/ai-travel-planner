import type { MenuItem, Place } from '../domain/place.js';

/**
 * The filter that a place search can apply.
 *
 * Every filter is optional. An omitted filter must not restrict the results.
 */
export interface PlaceSearchFilters {
  /** The category of the place, for example `museum`. */
  readonly category?: string;
  /** The district of the place, for example `Quận 3`. */
  readonly district?: string;
  /** The lowest acceptable price level (1..4). */
  readonly minPriceLevel?: number;
  /** The highest acceptable price level (1..4). */
  readonly maxPriceLevel?: number;
  /**
   * The ISO weekday number (0 = Monday .. 6 = Sunday) the place must be open
   * on.
   */
  readonly weekday?: number;
  /**
   * The local time of day, in minutes from midnight, the place must be open
   * at.
   */
  readonly minute?: number;
  /** The maximum number of records to return. */
  readonly limit?: number;
  /** The number of records to skip. */
  readonly offset?: number;
}

/** A place together with the data needed to decide its eligibility. */
export interface PlaceWithMenu extends Place {
  readonly menuItems: readonly MenuItem[];
  /**
   * The opening status at the requested weekday and time.
   *
   * Only present when the search actually asked for a weekday and a time.
   */
  readonly openingStatus?: {
    readonly open: boolean;
    readonly weekday: string;
    readonly time: string;
    readonly closesAtMinute: number | null;
  };
}

/** The result of a place search. */
export interface PlaceSearchResult {
  /**
   * The places that match the coarse filters of the repository.
   *
   * The repository does not paginate: it may return places that the domain
   * layer later rejects as ineligible or closed. Pagination is applied by the
   * service, after the domain filters, so that a page is never short.
   */
  readonly items: readonly PlaceWithMenu[];
  /** The number of candidate places. */
  readonly total: number;
  /** The requested limit, echoed back. */
  readonly limit: number;
  /** The requested offset, echoed back. */
  readonly offset: number;
}

export interface PlaceRepository {
  /**
   * Searches places with the given filters.
   *
   * The repository applies the coarse filters only: category, district, price
   * level and, for PostgreSQL, a **broad superset** of the opening-status
   * candidates. It does NOT apply the candidate eligibility rule and it does
   * NOT decide the final open/closed answer: the domain layer owns both, and
   * the service applies them after this call.
   *
   * A repository may therefore return a place that is later rejected as
   * ineligible or closed.
   */
  search(filters: PlaceSearchFilters): Promise<PlaceSearchResult>;

  /** Finds a place by its source id, together with its menu items. */
  findById(placeId: string): Promise<PlaceWithMenu | null>;
}

export interface MenuItemRepository {
  /** Finds the menu items of a place, ordered by their source id. */
  findByPlaceId(placeId: string): Promise<readonly MenuItem[]>;
}
