import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { PlacesService } from '../places/places.service.js';
import type {
  CheckInList,
  ReviewEligibility,
  PlaceReviewList,
  VisitMap,
  VisitMapPoint,
} from './domain/check-in.js';
import type {
  CheckInRepository,
  PlaceReviewRepository,
} from './check-in.repository.js';

/** The longest place id the dataset can produce. */
const MAX_PLACE_ID_LENGTH = 64;

/** The only ratings the UI offers and the brief implies: whole stars 1..5. */
export const MIN_RATING = 1;
export const MAX_RATING = 5;

function isWellFormedPlaceId(placeId: string): boolean {
  return (
    typeof placeId === 'string' &&
    placeId.trim() !== '' &&
    placeId.length <= MAX_PLACE_ID_LENGTH
  );
}

/**
 * Whether a coordinate pair can be drawn.
 *
 * A pin is only shown when both numbers are finite and inside the real ranges.
 * `0` is allowed as a value but is not treated as "missing": a place at the
 * equator is a place, and skipping it because 0 is falsy is exactly the bug
 * this check exists to prevent.
 */
function isDrawable(
  lat: number | null,
  lon: number | null,
): { lat: number; lon: number } | null {
  if (
    lat === null ||
    lon === null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }

  return { lat, lon };
}

function invalidPlaceId(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-place-id',
    code: 'INVALID_PLACE_ID',
    title: 'Bad Request',
    detail: 'The place id must be a non-empty id of the place dataset.',
  });
}

function placeNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'place-not-found',
    code: 'PLACE_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested place was not found.',
  });
}

/** A review without a visit is refused, and the message says why. */
function checkInRequired(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 403,
    type: 'check-in-required',
    code: 'CHECK_IN_REQUIRED',
    title: 'Forbidden',
    detail:
      'A place can be reviewed only after checking in there. Check in first.',
  });
}

function invalidRating(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-rating',
    code: 'INVALID_RATING',
    title: 'Bad Request',
    detail: `The rating must be a whole number from ${MIN_RATING} to ${MAX_RATING}.`,
  });
}

export interface CheckInDependencies {
  readonly checkIns: CheckInRepository;
  readonly reviews: PlaceReviewRepository;
  readonly places: PlacesService;
}

/**
 * Visits, the map of visits, and the reviews a visit unlocks.
 *
 * Every method takes the member from the caller, which the controller reads
 * from the verified token. No method accepts a member id from input, so there
 * is no path by which one member can read or change another's visits or
 * reviews.
 *
 * The review rule is enforced here, on the server, by reading the stored
 * visit: a request that merely claims to have checked in changes nothing.
 */
export class CheckInsService {
  constructor(private readonly dependencies: CheckInDependencies) {}

  async list(userId: string): Promise<CheckInList> {
    const items = await this.dependencies.checkIns.list(userId);

    return { items, total: items.length };
  }

  /**
   * The map of visited places.
   *
   * Built from the same stored visits as the list, so a want-to-go place can
   * never appear here. A visit whose place has no usable coordinates is
   * reported separately instead of being drawn at (0, 0) or silently dropped.
   */
  async visitMap(userId: string): Promise<VisitMap> {
    const visits = await this.dependencies.checkIns.list(userId);
    const points: VisitMapPoint[] = [];
    const withoutCoordinates: { placeId: string; name: string }[] = [];

    for (const visit of visits) {
      const point = isDrawable(visit.lat, visit.lon);

      if (point !== null) {
        points.push({
          placeId: visit.placeId,
          name: visit.name,
          district: visit.district,
          lat: point.lat,
          lon: point.lon,
        });
      } else {
        withoutCoordinates.push({
          placeId: visit.placeId,
          name: visit.name,
        });
      }
    }

    return { points, withoutCoordinates, total: visits.length };
  }

  /** Records a visit. Checking in twice keeps the first visit. */
  async checkIn(userId: string, placeId: string): Promise<CheckInList> {
    const id = await this.requirePlace(placeId);

    await this.dependencies.checkIns.checkIn(userId, id);

    return this.list(userId);
  }

  /** Removes a visit. Removing one that is not there is not an error. */
  async removeCheckIn(userId: string, placeId: string): Promise<CheckInList> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    await this.dependencies.checkIns.remove(userId, placeId);

    return this.list(userId);
  }

  /** Whether the member has checked in, for the place page. */
  async checkInStatus(userId: string, placeId: string): Promise<boolean> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    return this.dependencies.checkIns.has(userId, placeId);
  }

  /**
   * What the place page shows about reviewing: the stored visit, whether a
   * review is allowed, and the member's existing review.
   */
  async reviewEligibility(
    userId: string,
    placeId: string,
  ): Promise<ReviewEligibility> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    const visit = await this.dependencies.checkIns.find(userId, placeId);
    const review = await this.dependencies.reviews.find(userId, placeId);

    return {
      checkedIn: visit !== null,
      checkedInAt: visit?.checkedInAt ?? null,
      canReview: visit !== null,
      review,
    };
  }

  /**
   * Writes the member's review of a place.
   *
   * The check-in is read from the database, not from the request: the body
   * carries only the rating. A member without a stored visit is refused with
   * `403`, whether the request came from the UI or from a direct API call.
   *
   * Writing again edits the same review, because one member has at most one
   * review per place - the smallest predictable contract.
   */
  async review(
    userId: string,
    placeId: string,
    rating: unknown,
  ): Promise<ReviewEligibility> {
    const id = await this.requirePlace(placeId);
    const value = parseRating(rating);

    if (!(await this.dependencies.checkIns.has(userId, id))) {
      throw checkInRequired();
    }

    await this.dependencies.reviews.upsert(userId, id, value);

    return this.reviewEligibility(userId, id);
  }

  /** Removes the member's own review. Removing none is not an error. */
  async removeReview(
    userId: string,
    placeId: string,
  ): Promise<ReviewEligibility> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    await this.dependencies.reviews.remove(userId, placeId);

    return this.reviewEligibility(userId, placeId);
  }

  /** The member's own reviews, for the profile page. */
  async listReviews(userId: string): Promise<PlaceReviewList> {
    const items = await this.dependencies.reviews.list(userId);

    return { items, total: items.length };
  }

  /** The id of an existing place, or the matching problem. */
  private async requirePlace(placeId: string): Promise<string> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    if ((await this.dependencies.places.findById(placeId)) === null) {
      throw placeNotFound();
    }

    return placeId;
  }
}

/**
 * Reads the rating from untrusted input.
 *
 * Only a JSON number that is a whole star is accepted. `"4"`, `4.5`, `0`, `6`,
 * `null` and a missing field are all refused, so no client can round its way
 * into the range or pass a string the database would coerce.
 */
export function parseRating(rating: unknown): number {
  if (
    typeof rating !== 'number' ||
    !Number.isInteger(rating) ||
    rating < MIN_RATING ||
    rating > MAX_RATING
  ) {
    throw invalidRating();
  }

  return rating;
}
