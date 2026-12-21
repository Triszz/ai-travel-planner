export const CHECK_IN_REPOSITORY = Symbol('CHECK_IN_REPOSITORY');
export const PLACE_REVIEW_REPOSITORY = Symbol('PLACE_REVIEW_REPOSITORY');

import type {
  CheckInEntry,
  CheckInSummary,
  PlaceReviewEntry,
  PlaceReviewSummary,
} from './domain/check-in.js';

/**
 * Persistence of visits.
 *
 * Every method takes the member as an argument, because the caller is the only
 * source of identity: nothing here reads a member from a request body, and
 * there is no "find any" method that could return another member's rows.
 *
 * Checking in is idempotent: the pair (member, place) is the primary key, so a
 * second check-in keeps the first one's time instead of adding a visit.
 */
export interface CheckInRepository {
  /** One member's visits, newest first, joined with the place summary. */
  list(userId: string): Promise<CheckInSummary[]>;

  /** Records the visit, or leaves the existing one untouched. */
  checkIn(userId: string, placeId: string): Promise<CheckInEntry>;

  /** Removes the visit. Returns whether one existed. */
  remove(userId: string, placeId: string): Promise<boolean>;

  /** Whether this member has checked in at this place. */
  has(userId: string, placeId: string): Promise<boolean>;

  /** The stored visit, or null. Used to report its time. */
  find(userId: string, placeId: string): Promise<CheckInEntry | null>;
}

/**
 * Persistence of reviews.
 *
 * Private to their author: every method is filtered by the member, and no
 * method returns another member's review. The check-in rule is not enforced
 * here - this layer stores what the service, which reads the visits, allows.
 */
export interface PlaceReviewRepository {
  /** One member's reviews, most recently written first. */
  list(userId: string): Promise<PlaceReviewSummary[]>;

  /** Writes the review, replacing this member's earlier one for the place. */
  upsert(
    userId: string,
    placeId: string,
    rating: number,
  ): Promise<PlaceReviewEntry>;

  /** This member's review of one place, or null. */
  find(userId: string, placeId: string): Promise<PlaceReviewEntry | null>;

  /** Removes this member's review. Returns whether one existed. */
  remove(userId: string, placeId: string): Promise<boolean>;
}
