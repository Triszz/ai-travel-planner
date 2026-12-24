/**
 * The "your places" domain: visits (check-ins) and the reviews they unlock.
 *
 * The brief names four different facts about a place: wanting to go (an
 * intention), having been there (a visit), seeing the visits on a map, and
 * reviewing after a visit. Only the first was modelled before; a visit is
 * added here.
 *
 * A check-in is self-declared. It records that the member said they were at
 * the place, at a time the server chose. Nothing proves physical presence: no
 * location is read, and no GPS claim is made, because the brief asks for a
 * check-in rather than for tracking.
 */

/** One visit, as stored. */
export interface CheckInEntry {
  /** The dataset id of the place, for example `p001`. */
  readonly placeId: string;
  /** ISO 8601, when the member checked in. Server time, never client time. */
  readonly checkedInAt: string;
}

/**
 * A visit with the few place fields a list or a map needs.
 *
 * `lat`/`lon` are the dataset's coordinates, carried so the map can place a
 * pin. They are nullable because a pin without coordinates must be omitted
 * rather than drawn at (0, 0) - see `VisitMapPoint`.
 */
export interface CheckInSummary extends CheckInEntry {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
  readonly lat: number | null;
  readonly lon: number | null;
}

/** What the visit list returns: the entries and how many there are. */
export interface CheckInList {
  readonly items: readonly CheckInSummary[];
  readonly total: number;
}

/**
 * One pin of the visit map.
 *
 * A place whose coordinates are missing or out of range is not silently
 * dropped from the member's visits: it is listed in `withoutCoordinates`, so
 * the map says "2 places could not be placed" instead of showing a count that
 * does not match the visit list.
 */
export interface VisitMapPoint {
  readonly placeId: string;
  readonly name: string;
  readonly district: string;
  readonly lat: number;
  readonly lon: number;
}

export interface VisitMap {
  readonly points: readonly VisitMapPoint[];
  /** Visited places that cannot be drawn, by name, with the reason. */
  readonly withoutCoordinates: readonly {
    readonly placeId: string;
    readonly name: string;
  }[];
  readonly total: number;
}

/** A member's own review of a place. */
export interface PlaceReviewEntry {
  readonly placeId: string;
  /** Integer 1..5. */
  readonly rating: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A review with the place fields a list needs. */
export interface PlaceReviewSummary extends PlaceReviewEntry {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
}

/** What the review list returns. */
export interface PlaceReviewList {
  readonly items: readonly PlaceReviewSummary[];
  readonly total: number;
}

/**
 * What a place page needs to know for one member: whether they may review,
 * and the review they already wrote.
 *
 * `canReview` is computed on the server from the stored check-in. The UI
 * shows it, but it is never what decides: the write endpoint checks again.
 */
export interface ReviewEligibility {
  readonly checkedIn: boolean;
  readonly checkedInAt: string | null;
  readonly canReview: boolean;
  readonly review: PlaceReviewEntry | null;
}
