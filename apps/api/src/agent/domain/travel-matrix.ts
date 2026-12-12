/**
 * Travel-time matrix domain logic.
 *
 * The shared dataset (`travel_time_matrix.json`) publishes:
 *
 * - `place_ids`: the nodes, in a fixed order. A node's index is its position.
 * - `minutes`: a square matrix, `minutes[fromIndex][toIndex]`.
 *
 * Two rules matter and are easy to get wrong:
 *
 * 1. The matrix is **asymmetric**: going from A to B is not the time from B to
 *    A. The lookup must respect the direction.
 * 2. A `null` entry means "no known route", which is not the same as 0
 *    minutes. Missing data is never replaced by a default.
 *
 * Indices come from `place_ids`, never from an assumed ordering.
 */

/** A parsed travel-time matrix. */
export interface TravelMatrix {
  /** Node ids, in the order of the published `place_ids` array. */
  readonly placeIds: readonly string[];
  /** `minutes[fromIndex][toIndex]`, or `null` when no route is known. */
  readonly minutes: readonly (readonly (number | null)[])[];
  /**
   * `distance_m[fromIndex][toIndex]`, or `null` when no distance is known.
   *
   * `null` when the dataset publishes no `distance_m` matrix at all: distances
   * are then unknown, which is not the same as zero metres.
   */
  readonly distanceM: readonly (readonly (number | null)[])[] | null;
}

export type TravelLookup =
  | { readonly kind: 'found'; readonly minutes: number }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'no-data' };

export type TravelDistanceLookup =
  | { readonly kind: 'found'; readonly metres: number }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'no-data' };

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string' && entry.length > 0)
  );
}

function isMinutesRow(value: unknown, size: number): boolean {
  return (
    Array.isArray(value) &&
    value.length === size &&
    value.every(
      (entry) =>
        entry === null ||
        (typeof entry === 'number' &&
          Number.isSafeInteger(entry) &&
          entry >= 0),
    )
  );
}

/**
 * Builds a {@link TravelMatrix} from the raw dataset JSON.
 *
 * Returns `null` when the structure is not usable: missing arrays, duplicate
 * node ids, or a matrix that is not square with the node list. A malformed
 * matrix is a data problem, never a "no route" answer.
 */
export function buildTravelMatrix(raw: unknown): TravelMatrix | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const source = raw as Record<string, unknown>;
  const placeIds = source.place_ids;
  const minutes = source.minutes;

  if (!isStringArray(placeIds) || placeIds.length === 0) {
    return null;
  }

  if (new Set(placeIds).size !== placeIds.length) {
    return null;
  }

  if (!Array.isArray(minutes) || minutes.length !== placeIds.length) {
    return null;
  }

  if (!minutes.every((row) => isMinutesRow(row, placeIds.length))) {
    return null;
  }

  // `distance_m` is optional at the matrix level: a matrix may carry times
  // only. When it is present it must be square with the same nodes, because a
  // half-present matrix would silently index the wrong cell.
  const distanceM = source.distance_m;

  if (
    distanceM !== undefined &&
    (!Array.isArray(distanceM) ||
      distanceM.length !== placeIds.length ||
      !distanceM.every((row) => isMinutesRow(row, placeIds.length)))
  ) {
    return null;
  }

  return {
    placeIds: [...placeIds],
    minutes: minutes.map((row) => [...(row as (number | null)[])]) as (
      number | null
    )[][],
    distanceM: Array.isArray(distanceM)
      ? (distanceM.map((row) => [...(row as (number | null)[])]) as (
          number | null
        )[][])
      : null,
  };
}

/** The index of a node, or -1 when it is not part of the matrix. */
export function indexOfPlace(matrix: TravelMatrix, placeId: string): number {
  return matrix.placeIds.indexOf(placeId);
}

/**
 * Looks up the motorbike time from one place to another.
 *
 * The direction matters: `travelMinutes(matrix, 'a', 'b')` is not
 * `travelMinutes(matrix, 'b', 'a')`.
 */
export function travelMinutes(
  matrix: TravelMatrix,
  from: string,
  to: string,
): TravelLookup {
  const fromIndex = indexOfPlace(matrix, from);
  const toIndex = indexOfPlace(matrix, to);

  if (fromIndex === -1 || toIndex === -1) {
    return { kind: 'not-found' };
  }

  const value = matrix.minutes[fromIndex]?.[toIndex];

  if (value === null || value === undefined) {
    return { kind: 'no-data' };
  }

  return { kind: 'found', minutes: value };
}

/**
 * Looks up the motorbike distance from one place to another.
 *
 * The direction matters, exactly as it does for the time: the dataset does not
 * guarantee a symmetric matrix, so `travelDistance(matrix, 'a', 'b')` is not
 * `travelDistance(matrix, 'b', 'a')`.
 *
 * `not-found` means a node is not in the matrix; `no-data` means the pair has
 * no published distance, including the case where the dataset carries no
 * `distance_m` matrix at all. Neither is ever reported as 0 metres.
 */
export function travelDistance(
  matrix: TravelMatrix,
  from: string,
  to: string,
): TravelDistanceLookup {
  const fromIndex = indexOfPlace(matrix, from);
  const toIndex = indexOfPlace(matrix, to);

  if (fromIndex === -1 || toIndex === -1) {
    return { kind: 'not-found' };
  }

  const value = matrix.distanceM?.[fromIndex]?.[toIndex];

  if (value === null || value === undefined) {
    return { kind: 'no-data' };
  }

  return { kind: 'found', metres: value };
}
