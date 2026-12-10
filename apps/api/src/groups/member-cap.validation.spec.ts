import { describe, expect, it } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { parseCapBody } from './groups.validation.js';

function rejects(body: unknown) {
  try {
    parseCapBody(body);
  } catch (error) {
    expect(error).toBeInstanceOf(ProblemDetailsException);
    expect((error as ProblemDetailsException).status).toBe(400);
    expect((error as ProblemDetailsException).type).toBe(
      'invalid-request-body',
    );

    return;
  }

  throw new Error('Expected parseCapBody to throw');
}

/** Contract: groups-contract.md, section 5.1 (CAP-05, CAP-06). */
describe('parseCapBody', () => {
  it.each([0, 1, 250_000, 1_000_000_000])('CVAL-01: accepts %d', (value) => {
    expect(parseCapBody({ spendingCapVnd: value })).toEqual({
      spendingCapVnd: value,
    });
  });

  it('CVAL-02: accepts null, which clears the cap', () => {
    expect(parseCapBody({ spendingCapVnd: null })).toEqual({
      spendingCapVnd: null,
    });
  });

  it.each([
    ['negative', -1],
    ['above the limit', 1_000_000_001],
    ['a decimal', 100_000.5],
    ['a numeric string', '250000'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a boolean', true],
    ['an object', { amount: 1 }],
    ['an array', [1]],
    ['undefined', undefined],
  ])('CVAL-03: rejects %s', (_name, value) => {
    rejects({ spendingCapVnd: value });
  });

  it('CVAL-04: rejects a body without the field', () => {
    rejects({});
    rejects({ capVnd: 100_000 });
  });

  it.each([undefined, null, 'x', 42, [1, 2]])(
    'CVAL-05: rejects a body that is not an object (%j)',
    (body) => {
      rejects(body);
    },
  );

  it('CVAL-06: returns only the known field', () => {
    expect(
      parseCapBody({ spendingCapVnd: 5, userId: 'x', role: 'owner' }),
    ).toEqual({ spendingCapVnd: 5 });
  });
});
