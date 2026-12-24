export const SAVED_PLACE_REPOSITORY = Symbol('SAVED_PLACE_REPOSITORY');

import type {
  SavedPlaceEntry,
  SavedPlaceSummary,
} from './domain/saved-place.js';

/**
 * Persistence of want-to-go places.
 *
 * Every method takes the member as an argument because the caller is the only
 * source of identity: the implementation never reads a member from the request
 * body, and there is no "find any" method that could return another member's
 * rows.
 *
 * Saving is idempotent: the pair (member, place) is unique, so saving twice
 * leaves one entry rather than an error or a duplicate.
 */
export interface SavedPlaceRepository {
  /** One member's places, newest first. */
  list(userId: string): Promise<SavedPlaceSummary[]>;

  /** Adds the place, or leaves the existing entry untouched. */
  save(userId: string, placeId: string): Promise<SavedPlaceEntry>;

  /** Removes the place. Returns whether an entry existed. */
  remove(userId: string, placeId: string): Promise<boolean>;

  /** Whether this member already saved this place. */
  has(userId: string, placeId: string): Promise<boolean>;
}
