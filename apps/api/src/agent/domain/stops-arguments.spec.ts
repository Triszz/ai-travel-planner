import { describe, expect, it } from 'vitest';

import { parseStopsArguments, STOPS_SHAPE_HINT } from './stops-arguments.js';

const stop = {
  date: '2026-12-14',
  place: 'p001',
  start: '09:00',
  end: '10:00',
  items: [{ item: 'p001-m1', qty: 1, for: ['me'] }],
};

describe('STOPS_SHAPE_HINT', () => {
  it('SA-01: describes stops as an array, matching the declared schema', () => {
    // The model-facing schema declares `stops` as an array, and eval.mjs
    // scores a JSON string as a wrong call, so the description must not
    // contradict them.
    expect(STOPS_SHAPE_HINT).toContain('stops is an array');
    expect(STOPS_SHAPE_HINT).not.toMatch(/JSON string/i);
  });

  it('SA-02: still spells out the stop shape and rejects the plan JSON shape', () => {
    expect(STOPS_SHAPE_HINT).toContain('"date"');
    expect(STOPS_SHAPE_HINT).toContain('"items"');
    expect(STOPS_SHAPE_HINT).toContain(
      'never placeId/startAt/endAt/selectedItems',
    );
  });
});

describe('parseStopsArguments', () => {
  it('SA-03: accepts an array, the declared shape', () => {
    expect(parseStopsArguments({ stops: [stop] })).toEqual({
      ok: true,
      value: [stop],
    });
  });

  it('SA-04: still accepts JSON text of the same array, for direct callers', () => {
    expect(parseStopsArguments({ stops: JSON.stringify([stop]) })).toEqual({
      ok: true,
      value: [stop],
    });
  });

  it('SA-05: rejects a string that is not a stop array', () => {
    expect(parseStopsArguments({ stops: '{"stops":[]}' })).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
  });

  it('SA-06: rejects an unknown argument before any lookup', () => {
    expect(parseStopsArguments({ stops: [stop], groupId: 'g1' })).toMatchObject(
      { ok: false, code: 'INVALID_ARGUMENTS' },
    );
  });
});
