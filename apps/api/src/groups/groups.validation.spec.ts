import { describe, expect, it } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  isEmptyBody,
  isGroupId,
  parseCreateGroupBody,
  parseUpdateGroupBody,
} from './groups.validation.js';

function expectInvalidBody(action: () => unknown) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ProblemDetailsException);
    expect(error).toMatchObject({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
    });

    return;
  }

  expect.fail('Expected a 400 invalid-request-body problem');
}

describe('parseCreateGroupBody', () => {
  it('GV-01: returns the name and the total of a valid body', () => {
    expect(
      parseCreateGroupBody({
        name: 'Saigon weekend',
        totalBudgetVnd: 4_000_000,
      }),
    ).toEqual({ name: 'Saigon weekend', totalBudgetVnd: 4_000_000 });
  });

  it('GV-02: trims the name', () => {
    expect(
      parseCreateGroupBody({ name: '  Trip  ', totalBudgetVnd: 1 }).name,
    ).toBe('Trip');
  });

  it('GV-03: ignores unknown fields such as ownerId and never returns them', () => {
    const parsed = parseCreateGroupBody({
      name: 'Trip',
      totalBudgetVnd: 1000,
      ownerId: 'someone-else',
      id: 'chosen',
    });

    expect(Object.keys(parsed).sort()).toEqual(['name', 'totalBudgetVnd']);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'text'],
    ['an array', [{ name: 'Trip', totalBudgetVnd: 1 }]],
  ])('GV-04: rejects a body that is %s', (_name, body) => {
    expectInvalidBody(() => parseCreateGroupBody(body));
  });

  it.each([
    ['missing', undefined],
    ['a number', 5],
    ['empty', ''],
    ['blank', '   '],
    ['81 characters', 'a'.repeat(81)],
  ])('GV-05: rejects a name that is %s', (_label, name) => {
    expectInvalidBody(() =>
      parseCreateGroupBody({ name, totalBudgetVnd: 1000 }),
    );
  });

  it('GV-06: accepts a name of exactly 80 characters', () => {
    const name = 'a'.repeat(80);

    expect(parseCreateGroupBody({ name, totalBudgetVnd: 1000 }).name).toBe(
      name,
    );
  });

  it.each([
    ['missing', undefined],
    ['zero', 0],
    ['negative', -1],
    ['a decimal', 1.5],
    ['a string', '1000'],
    ['null', null],
    ['a boolean', true],
    ['1_000_000_001', 1_000_000_001],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('GV-07: rejects a total that is %s', (_label, totalBudgetVnd) => {
    expectInvalidBody(() =>
      parseCreateGroupBody({ name: 'Trip', totalBudgetVnd }),
    );
  });

  it.each([1, 1_000_000_000])(
    'GV-08: accepts the total %d (both limits are inclusive)',
    (total) => {
      expect(
        parseCreateGroupBody({ name: 'Trip', totalBudgetVnd: total })
          .totalBudgetVnd,
      ).toBe(total);
    },
  );
});

describe('parseUpdateGroupBody', () => {
  it('GV-10: returns only the new total', () => {
    expect(
      parseUpdateGroupBody({
        totalBudgetVnd: 2_000_000,
        name: 'ignored',
        ownerId: 'x',
      }),
    ).toEqual({ totalBudgetVnd: 2_000_000 });
  });

  it.each([
    ['no body', undefined],
    ['an empty object', {}],
    ['a string total', { totalBudgetVnd: '1' }],
    ['zero', { totalBudgetVnd: 0 }],
    ['1_000_000_001', { totalBudgetVnd: 1_000_000_001 }],
    ['a decimal', { totalBudgetVnd: 10.5 }],
  ])('GV-11: rejects %s', (_label, body) => {
    expectInvalidBody(() => parseUpdateGroupBody(body));
  });

  it('GV-12: accepts 1_000_000_000', () => {
    expect(parseUpdateGroupBody({ totalBudgetVnd: 1_000_000_000 })).toEqual({
      totalBudgetVnd: 1_000_000_000,
    });
  });
});

describe('isGroupId', () => {
  it('GV-20: accepts a UUID in either case', () => {
    expect(isGroupId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isGroupId('550E8400-E29B-41D4-A716-446655440000')).toBe(true);
  });

  it.each([
    '',
    'abc',
    '123',
    '550e8400-e29b-41d4-a716-44665544000',
    '../etc/passwd',
    'null',
  ])('GV-21: rejects %j', (value) => {
    expect(isGroupId(value)).toBe(false);
  });
});

describe('isEmptyBody', () => {
  it.each([undefined, {}])('GV-30: %j is empty', (body) => {
    expect(isEmptyBody(body)).toBe(true);
  });

  it.each([{ a: 1 }, [], [1], 'text', 0, null])(
    'GV-31: %j is not empty',
    (body) => {
      expect(isEmptyBody(body)).toBe(false);
    },
  );
});
