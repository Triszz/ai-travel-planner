import { describe, expect, it } from 'vitest';

import { parseStops } from './plan-stop.js';

const valid = {
  date: '2026-12-14',
  place: 'p001',
  start: '09:00',
  end: '10:30',
  items: [{ item: 'p001-m1', qty: 2, for: ['me'] }],
};

describe('parseStops', () => {
  it('PS-01: accepts a valid stop list', () => {
    expect(parseStops([valid])).toEqual({ ok: true, value: [valid] });
  });

  it('PS-02: qty and for are optional', () => {
    const result = parseStops([{ ...valid, items: [{ item: 'p001-m1' }] }]);

    expect(result.ok).toBe(true);
  });

  it('PS-03: rejects a non-array and an empty list', () => {
    expect(parseStops(null)).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(parseStops([])).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-04: rejects an unknown key instead of ignoring it', () => {
    expect(parseStops([{ ...valid, memberId: 'u1' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', price: 1 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-04b: a total or price supplied by the model is a SCHEMA error, never used', () => {
    for (const key of ['totalVnd', 'total', 'costVnd', 'priceVnd']) {
      expect(parseStops([{ ...valid, [key]: 1 }])).toMatchObject({
        ok: false,
        code: 'SCHEMA',
      });
    }

    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', totalVnd: 1 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-05: rejects a bad date and a non-requested date format', () => {
    expect(parseStops([{ ...valid, date: '2026-02-30' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(parseStops([{ ...valid, date: '14-12-2026' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
  });

  it('PS-06: rejects a time that is not HH:MM, or past 24:00 as a start', () => {
    expect(parseStops([{ ...valid, start: '9:00' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(parseStops([{ ...valid, start: '25:00' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
  });

  it('PS-07: accepts 24:00 as an end', () => {
    expect(parseStops([{ ...valid, end: '24:00' }])).toMatchObject({
      ok: true,
    });
  });

  it('PS-08: rejects an end that is not after the start', () => {
    expect(
      parseStops([{ ...valid, start: '10:00', end: '10:00' }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops([{ ...valid, start: '11:00', end: '10:00' }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-09: rejects an empty place id and an empty item id', () => {
    expect(parseStops([{ ...valid, place: '  ' }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(parseStops([{ ...valid, items: [{ item: '' }] }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
  });

  it('PS-10: rejects qty below 1 or fractional', () => {
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', qty: 0 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', qty: 1.5 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-11: rejects an empty, duplicated or non-string for list', () => {
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', for: [] }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops([
        { ...valid, items: [{ item: 'p001-m1', for: ['me', 'me'] }] },
      ]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', for: [1] }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  /**
   * D-4 (M3-R4 audit): `items: []` is a **valid** shape.
   *
   * `travel-eval/eval.mjs` rejects only a non-list:
   *
   *     if (!Array.isArray(s.items)) out.push('"items" must be a list ([] when nothing is chosen)');
   *
   * and the evaluator's own error text says `[]` is how "nothing is chosen" is
   * written; `travel-eval/README.md:186` documents the same. The rule layer,
   * not the schema layer, is what turns an empty list into `NO_ITEM`.
   */
  it('PS-12: accepts an empty items array as "nothing chosen here"', () => {
    expect(parseStops([{ ...valid, items: [] }])).toEqual({
      ok: true,
      value: [{ ...valid, items: [] }],
    });
  });

  it('PS-18: a missing items property is not an empty list', () => {
    // `null`/missing is a shape error; `[]` is a valid empty selection.
    const withoutItems: Record<string, unknown> = { ...valid };
    delete withoutItems.items;

    expect(parseStops([withoutItems])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(parseStops([{ ...valid, items: null }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
  });

  it('PS-19: a non-array items value is still rejected', () => {
    for (const bad of [{}, 'p001-m1', 3, true]) {
      expect(parseStops([{ ...valid, items: bad }])).toMatchObject({
        ok: false,
        code: 'SCHEMA',
      });
    }
  });

  it('PS-20: an empty items array does not excuse a malformed later entry', () => {
    // Accepting `[]` must not loosen the entry checks themselves.
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', qty: 0 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(parseStops([{ ...valid, items: [{ qty: 1 }] }])).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', for: [] }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops([{ ...valid, items: [{ item: 'p001-m1', unknown: 1 }] }]),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('PS-21: a valid non-empty items array is unchanged by the empty-list rule', () => {
    const result = parseStops([valid]);

    expect(result).toEqual({ ok: true, value: [valid] });
  });

  it('PS-13: does not mutate the input', () => {
    const input = [structuredClone(valid)];

    parseStops(input);

    expect(input).toEqual([valid]);
  });

  it('PS-14: reports the index of the first bad stop', () => {
    const result = parseStops([valid, { ...valid, start: 'bad' }]);

    expect(result).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(result.ok === false && result.message).toContain('[1]');
  });

  /**
   * R-5 (M3-R1). `M3_DESIGN.md:219` requires an array length limit on `stops`
   * ("for example `stops` <= 50"), and `M3_DESIGN.md:441` requires the tools to
   * accept exactly the documented arguments. The limit is currently missing:
   * `parseStops` checks only that the array is non-empty.
   */
  it('PS-15: accepts exactly 50 stops, the documented maximum', () => {
    const fifty = Array.from({ length: 50 }, () => structuredClone(valid));

    expect(parseStops(fifty)).toMatchObject({ ok: true });
  });

  it('PS-16: rejects 51 stops, one past the documented maximum', () => {
    const fiftyOne = Array.from({ length: 51 }, () => structuredClone(valid));

    const result = parseStops(fiftyOne);

    expect(result).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(result.ok === false && result.message).toMatch(/50/);
  });

  it('PS-17: the maximum leaves the existing empty and malformed cases unchanged', () => {
    expect(parseStops([])).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      parseStops(
        Array.from({ length: 50 }, () => structuredClone(valid)).concat([
          { ...valid, start: 'nope' },
        ]),
      ),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });
});
