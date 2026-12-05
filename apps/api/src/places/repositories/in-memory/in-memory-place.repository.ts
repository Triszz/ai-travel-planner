import type { OpeningHours } from '../../domain/opening-hours.js';
import type { MenuItem, Place } from '../../domain/place.js';
import type {
  PlaceRepository,
  PlaceSearchFilters,
  PlaceSearchResult,
  PlaceWithMenu,
} from '../place.repository.js';

/**
 * The in-memory implementation of {@link PlaceRepository}.
 *
 * It is used by the unit tests and by the end-to-end tests, so the API can be
 * exercised without a database.
 *
 * Like every repository it applies the coarse filters only. The candidate
 * eligibility rule and the exact opening status are applied by the service.
 */
export class InMemoryPlaceRepository implements PlaceRepository {
  readonly places = new Map<string, PlaceWithMenu>();

  /** The filters of the last search, for assertions in the tests. */
  lastSearchFilters: PlaceSearchFilters | null = null;

  constructor(places: readonly PlaceWithMenu[] = []) {
    for (const place of places) {
      this.places.set(place.id, place);
    }
  }

  async listPlaces(): Promise<readonly Place[]> {
    return [...this.places.values()];
  }

  async listMenuItems(): Promise<readonly MenuItem[]> {
    return [...this.places.values()].flatMap((place) => place.menuItems);
  }

  async search(filters: PlaceSearchFilters): Promise<PlaceSearchResult> {
    this.lastSearchFilters = filters;

    const matches = [...this.places.values()]
      .filter((place) => {
        if (
          filters.category !== undefined &&
          place.category !== filters.category
        ) {
          return false;
        }

        if (
          filters.district !== undefined &&
          place.district !== filters.district
        ) {
          return false;
        }

        if (
          filters.minPriceLevel !== undefined &&
          place.priceLevel < filters.minPriceLevel
        ) {
          return false;
        }

        if (
          filters.maxPriceLevel !== undefined &&
          place.priceLevel > filters.maxPriceLevel
        ) {
          return false;
        }

        return true;
      })
      .sort((left, right) =>
        left.name === right.name
          ? left.id.localeCompare(right.id)
          : left.name.localeCompare(right.name),
      );

    const offset = filters.offset ?? 0;
    const limit = filters.limit ?? matches.length;

    return {
      items: matches,
      total: matches.length,
      limit,
      offset,
    };
  }

  async findById(placeId: string): Promise<PlaceWithMenu | null> {
    return this.places.get(placeId) ?? null;
  }
}

/** Builds an opening hours structure for the tests. */
export function buildTestOpeningHours(
  periods: Partial<
    Record<keyof OpeningHours, OpeningHours[keyof OpeningHours]>
  >,
): OpeningHours {
  return {
    mon: periods.mon ?? [],
    tue: periods.tue ?? [],
    wed: periods.wed ?? [],
    thu: periods.thu ?? [],
    fri: periods.fri ?? [],
    sat: periods.sat ?? [],
    sun: periods.sun ?? [],
  };
}
