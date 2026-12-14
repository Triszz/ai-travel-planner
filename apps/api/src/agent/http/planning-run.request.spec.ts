import { describe, expect, it } from 'vitest';

import {
  parsePlanningRunBody,
  PlanningRunRequestError,
} from './planning-run.request.js';

/**
 * The request contract of `POST /planning-runs`.
 *
 * The body carries planning intent only. Identity, membership and spending
 * limits are never accepted here, and the context the M6 rules need (date,
 * hours, starting point) is required rather than defaulted.
 */

const valid = {
  prompt: 'A museum day',
  date: '2026-12-14',
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

function codeOf(body: unknown): string {
  try {
    parsePlanningRunBody(body);
  } catch (error) {
    if (error instanceof PlanningRunRequestError) {
      return String(error.problem.code);
    }

    throw error;
  }

  return 'PARSE_FAILED_TO_THROW';
}

describe('parsePlanningRunBody', () => {
  it('RC-01: accepts the full planning intent and trims the prompt', () => {
    const parsed = parsePlanningRunBody({
      ...valid,
      prompt: '  A museum day  ',
    });

    expect(parsed).toMatchObject({
      prompt: 'A museum day',
      date: '2026-12-14',
      hoursFrom: '09:00',
      hoursTo: '17:00',
      startingPoint: 'p001',
      groupId: null,
      amountVnd: null,
    });
  });

  it('RC-02: keeps groupId as a selector only, and an individual amount', () => {
    const parsed = parsePlanningRunBody({
      ...valid,
      groupId: '660e8400-e29b-41d4-a716-446655440000',
    });

    expect(parsed.groupId).toBe('660e8400-e29b-41d4-a716-446655440000');
    expect(parsed.amountVnd).toBeNull();

    const individual = parsePlanningRunBody({ ...valid, amountVnd: 500_000 });

    expect(individual.amountVnd).toBe(500_000);
  });

  it.each([
    ['userId', { userId: 'someone-else' }],
    ['role', { role: 'OWNER' }],
    ['memberCap', { memberCap: 999_999_999 }],
    ['totalBudget', { totalBudgetVnd: 999_999_999 }],
    ['budget', { budget: 999_999_999 }],
  ])(
    'RC-03: a trusted field smuggled as %s is rejected as unknown',
    (_name, extra) => {
      expect(codeOf({ ...valid, ...extra })).toBe('UNKNOWN_FIELD');
    },
  );

  it('RC-04: no hoursFrom is INVALID_HOURS, never a default window', () => {
    const { hoursFrom: _omitted, ...without } = valid;

    expect(codeOf(without)).toBe('INVALID_HOURS');
  });

  it('RC-05: no startingPoint is INVALID_STARTING_POINT, never a default', () => {
    const { startingPoint: _omitted, ...without } = valid;

    expect(codeOf(without)).toBe('INVALID_STARTING_POINT');
  });

  it('RC-06: a blank or overlong starting point is rejected', () => {
    expect(codeOf({ ...valid, startingPoint: '   ' })).toBe(
      'INVALID_STARTING_POINT',
    );
    expect(codeOf({ ...valid, startingPoint: 'p'.repeat(201) })).toBe(
      'INVALID_STARTING_POINT',
    );
  });

  it('RC-07: a malformed clock time is rejected', () => {
    for (const bad of ['9:00', '09:60', '0900', '24:30', 'aa:bb', 900]) {
      expect(codeOf({ ...valid, hoursFrom: bad })).toBe('INVALID_HOURS');
    }
  });

  it('RC-08: hoursTo before or equal to hoursFrom is rejected', () => {
    expect(codeOf({ ...valid, hoursTo: '08:00' })).toBe('INVALID_HOURS');
    expect(codeOf({ ...valid, hoursFrom: '09:00', hoursTo: '09:00' })).toBe(
      'INVALID_HOURS',
    );
  });

  it('RC-09: a 26:00 closing is not a single-day window', () => {
    // `parseClockTime` accepts 26:00 for an overnight opening period, but a
    // request window is one day, so it is refused rather than read as another.
    expect(codeOf({ ...valid, hoursTo: '26:00' })).toBe('INVALID_HOURS');
  });

  it('RC-10: an invalid date is rejected', () => {
    expect(codeOf({ ...valid, date: '2026-02-30' })).toBe('INVALID_DATE');
    expect(codeOf({ ...valid, date: '14-12-2026' })).toBe('INVALID_DATE');
  });

  it('RC-11: an amount with a group is rejected, so it cannot look like a budget', () => {
    expect(
      codeOf({
        ...valid,
        groupId: '660e8400-e29b-41d4-a716-446655440000',
        amountVnd: 1_000_000,
      }),
    ).toBe('INVALID_AMOUNT');
  });

  it('RC-12: an amount must be whole VND, 0 or more', () => {
    for (const bad of [-1, 1.5, '500000', Number.MAX_SAFE_INTEGER + 1]) {
      expect(codeOf({ ...valid, amountVnd: bad })).toBe('INVALID_AMOUNT');
    }

    expect(codeOf({ ...valid, amountVnd: 0 })).toBe('PARSE_FAILED_TO_THROW');
  });

  it('RC-13: a non-object body and an empty prompt are rejected', () => {
    expect(codeOf([])).toBe('INVALID_REQUEST_BODY');
    expect(codeOf(null)).toBe('INVALID_REQUEST_BODY');
    expect(codeOf({ ...valid, prompt: '   ' })).toBe('INVALID_PROMPT');
    expect(codeOf({ ...valid, prompt: 'x'.repeat(2001) })).toBe(
      'INVALID_PROMPT',
    );
  });
});
