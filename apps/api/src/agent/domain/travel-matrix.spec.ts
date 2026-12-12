import { describe, expect, it } from 'vitest';

import {
  buildTravelMatrix,
  indexOfPlace,
  travelDistance,
  travelMinutes,
  type TravelMatrix,
} from './travel-matrix.js';

/** Three nodes where a -> b is 10 and b -> a is 25 (the matrix is asymmetric). */
const raw = {
  place_ids: ['a', 'b', 'c'],
  minutes: [
    [0, 10, 7],
    [25, 0, 3],
    [null, 4, 0],
  ],
};

function matrix(): TravelMatrix {
  const built = buildTravelMatrix(raw);

  if (!built) {
    throw new Error('fixture must build');
  }

  return built;
}

describe('buildTravelMatrix', () => {
  it('TM-01: keeps the published node order', () => {
    expect(matrix().placeIds).toEqual(['a', 'b', 'c']);
  });

  it('TM-02: rejects a matrix that is not square with the nodes', () => {
    expect(
      buildTravelMatrix({ place_ids: ['a', 'b'], minutes: [[0, 1]] }),
    ).toBeNull();
  });

  it('TM-03: rejects duplicate node ids', () => {
    expect(
      buildTravelMatrix({
        place_ids: ['a', 'a'],
        minutes: [
          [0, 1],
          [1, 0],
        ],
      }),
    ).toBeNull();
  });

  it('TM-04: rejects a negative or fractional time', () => {
    expect(
      buildTravelMatrix({
        place_ids: ['a', 'b'],
        minutes: [
          [0, -1],
          [1, 0],
        ],
      }),
    ).toBeNull();

    expect(
      buildTravelMatrix({
        place_ids: ['a', 'b'],
        minutes: [
          [0, 1.5],
          [1, 0],
        ],
      }),
    ).toBeNull();
  });

  it('TM-05: rejects a non-object and an empty node list', () => {
    expect(buildTravelMatrix(null)).toBeNull();
    expect(buildTravelMatrix([])).toBeNull();
    expect(buildTravelMatrix({ place_ids: [], minutes: [] })).toBeNull();
  });

  it('TM-06: does not alias the input arrays', () => {
    const source = {
      place_ids: ['a', 'b'],
      minutes: [
        [0, 5],
        [6, 0],
      ],
    };
    const built = buildTravelMatrix(source);

    source.minutes[0]![1] = 999;

    expect(built?.minutes[0]?.[1]).toBe(5);
  });
});

describe('indexOfPlace', () => {
  it('TM-07: uses place_ids order, not an assumed one', () => {
    expect(indexOfPlace(matrix(), 'a')).toBe(0);
    expect(indexOfPlace(matrix(), 'c')).toBe(2);
    expect(indexOfPlace(matrix(), 'zzz')).toBe(-1);
  });
});

describe('travelMinutes', () => {
  it('TM-08: respects the direction of an asymmetric pair', () => {
    expect(travelMinutes(matrix(), 'a', 'b')).toEqual({
      kind: 'found',
      minutes: 10,
    });
    expect(travelMinutes(matrix(), 'b', 'a')).toEqual({
      kind: 'found',
      minutes: 25,
    });
  });

  it('TM-09: an unknown node is not-found, never 0', () => {
    expect(travelMinutes(matrix(), 'a', 'zzz')).toEqual({ kind: 'not-found' });
    expect(travelMinutes(matrix(), 'zzz', 'a')).toEqual({ kind: 'not-found' });
  });

  it('TM-10: a null entry is no-data, distinct from 0 minutes', () => {
    expect(travelMinutes(matrix(), 'c', 'a')).toEqual({ kind: 'no-data' });
    expect(travelMinutes(matrix(), 'a', 'a')).toEqual({
      kind: 'found',
      minutes: 0,
    });
  });

  it('TM-11: a zero-minute route with a real entry is found, not no-data', () => {
    expect(travelMinutes(matrix(), 'c', 'c')).toEqual({
      kind: 'found',
      minutes: 0,
    });
  });
});

/**
 * R-4 (M3-R1). `agent-tools-contract.md:112` requires
 * `{ from, to, minutes, distanceM }`, and the dataset publishes `distance_m`
 * indexed by its own `place_ids` (`data/README.md`, travel matrix section).
 */
describe('travelDistance (R-4)', () => {
  const withDistance = {
    place_ids: ['a', 'b', 'c'],
    minutes: [
      [0, 10, 7],
      [25, 0, 3],
      [null, 4, 0],
    ],
    distance_m: [
      [0, 2389, 1842],
      [2542, 0, 900],
      [null, 1200, 0],
    ],
  };

  function built() {
    return buildTravelMatrix(withDistance);
  }

  it('TM-12: parses distance_m using the dataset place_ids order', () => {
    const matrix = built();

    expect(matrix).not.toBeNull();
    expect(matrix?.distanceM).toEqual([
      [0, 2389, 1842],
      [2542, 0, 900],
      [null, 1200, 0],
    ]);
  });

  it('TM-13: a distance lookup follows the same direction as the time', () => {
    expect(travelDistance(built()!, 'a', 'b')).toEqual({
      kind: 'found',
      metres: 2389,
    });
    expect(travelDistance(built()!, 'b', 'a')).toEqual({
      kind: 'found',
      metres: 2542,
    });
  });

  it('TM-14: asymmetric distances are preserved, not mirrored', () => {
    expect(travelDistance(built()!, 'a', 'c')).toEqual({
      kind: 'found',
      metres: 1842,
    });
    expect(travelDistance(built()!, 'c', 'a')).toEqual({ kind: 'no-data' });
  });

  it('TM-15: a zero-distance pair is a real answer, not no-data', () => {
    expect(travelDistance(built()!, 'a', 'a')).toEqual({
      kind: 'found',
      metres: 0,
    });
  });

  it('TM-16: an unknown node is not-found for distance too', () => {
    expect(travelDistance(built()!, 'a', 'zzz')).toEqual({ kind: 'not-found' });
  });

  it('TM-17: a matrix without distance_m has no distances, never a guess', () => {
    const without = buildTravelMatrix(raw);

    expect(without).not.toBeNull();
    expect(without?.distanceM ?? null).toBeNull();
  });
});
