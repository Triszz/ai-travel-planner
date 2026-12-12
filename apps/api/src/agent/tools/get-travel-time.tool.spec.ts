import { describe, expect, it } from 'vitest';

import { buildTravelMatrix } from '../domain/travel-matrix.js';
import { getTravelTimeTool } from './get-travel-time.tool.js';

const matrix = buildTravelMatrix({
  place_ids: ['p001', 'p002'],
  minutes: [
    [0, 12],
    [30, 0],
  ],
});

const context = { userId: 'u1', groupId: null };

function tool() {
  if (!matrix) {
    throw new Error('fixture must build');
  }

  return getTravelTimeTool(async () => matrix);
}

describe('get_travel_time', () => {
  it('TT-01: returns the direction asked for', async () => {
    expect(await tool().run({ from: 'p001', to: 'p002' }, context)).toEqual({
      ok: true,
      data: { from: 'p001', to: 'p002', minutes: 12 },
    });

    expect(await tool().run({ from: 'p002', to: 'p001' }, context)).toEqual({
      ok: true,
      data: { from: 'p002', to: 'p001', minutes: 30 },
    });
  });

  it('TT-02: an unknown place is NOT_FOUND', async () => {
    expect(
      await tool().run({ from: 'p001', to: 'p999' }, context),
    ).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('TT-03: a zero-minute route is a real answer, not no-data', async () => {
    expect(await tool().run({ from: 'p001', to: 'p001' }, context)).toEqual({
      ok: true,
      data: { from: 'p001', to: 'p001', minutes: 0 },
    });
  });

  it('TT-04: a null matrix entry is NO_DATA', async () => {
    const sparse = buildTravelMatrix({
      place_ids: ['a', 'b'],
      minutes: [
        [0, null],
        [5, 0],
      ],
    });

    if (!sparse) {
      throw new Error('fixture must build');
    }

    expect(
      await getTravelTimeTool(async () => sparse).run(
        { from: 'a', to: 'b' },
        context,
      ),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('TT-05: a malformed matrix is NO_DATA, never a fabricated time', async () => {
    expect(
      await getTravelTimeTool(async () => null).run(
        { from: 'p001', to: 'p002' },
        context,
      ),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('TT-06: rejects a missing, unknown or identity argument before any lookup', async () => {
    let loads = 0;
    const t = getTravelTimeTool(async () => {
      loads += 1;

      return matrix;
    });

    expect(t.parse({ from: 'p001' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ from: 'p001', to: 'p002', userId: 'u2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ from: 'p001', to: 'p002', groupId: 'g1' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(loads).toBe(0);
  });

  it('TT-07: a loader failure is reported, never thrown', async () => {
    const t = getTravelTimeTool(async () => {
      throw new Error('disk on fire');
    });

    expect(await t.run({ from: 'p001', to: 'p002' }, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });
});

/**
 * R-4 (M3-R1). `agent-tools-contract.md:112` documents the result as
 * `{ from, to, minutes, distanceM }`. The dataset publishes `distance_m`
 * indexed by its own `place_ids`.
 */
describe('get_travel_time distanceM (R-4)', () => {
  const withDistance = buildTravelMatrix({
    place_ids: ['p001', 'p002'],
    minutes: [
      [0, 12],
      [30, 0],
    ],
    distance_m: [
      [0, 2389],
      [2542, 0],
    ],
  });

  function toolWithDistance() {
    if (!withDistance) {
      throw new Error('fixture must build');
    }

    return getTravelTimeTool(async () => withDistance);
  }

  it('TT-08: the result includes distanceM beside minutes', async () => {
    const result = await toolWithDistance().run(
      { from: 'p001', to: 'p002' },
      context,
    );

    expect(result.ok && result.data).toMatchObject({
      from: 'p001',
      to: 'p002',
      minutes: 12,
      distanceM: 2389,
    });
  });

  it('TT-09: distanceM follows the requested direction', async () => {
    const back = await toolWithDistance().run(
      { from: 'p002', to: 'p001' },
      context,
    );

    expect(back.ok && back.data).toMatchObject({
      minutes: 30,
      distanceM: 2542,
    });
  });

  it('TT-10: a pair with no known distance is NO_DATA, never a fabricated 0', async () => {
    const noDistance = buildTravelMatrix({
      place_ids: ['a', 'b'],
      minutes: [
        [0, 5],
        [6, 0],
      ],
      distance_m: [
        [0, null],
        [null, 0],
      ],
    });

    if (!noDistance) {
      throw new Error('fixture must build');
    }

    expect(
      await getTravelTimeTool(async () => noDistance).run(
        { from: 'a', to: 'b' },
        context,
      ),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('TT-11: a matrix without distance data is NO_DATA for the distance field', async () => {
    // The published dataset always has distance_m; a matrix that lost it must
    // not silently report 0 metres.
    const result = await tool().run({ from: 'p001', to: 'p002' }, context);

    expect(result.ok && 'distanceM' in result.data).toBe(false);
  });
});
