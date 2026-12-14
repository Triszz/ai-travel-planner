import type { ProblemDetailsExceptionOptions } from '../../common/http/problem-details.exception.js';
import {
  MAX_STARTING_POINT_LENGTH,
  isClockTime,
  requestWindowProblem,
} from '../domain/request-window.js';

/**
 * The request body of a planning run.
 *
 * Only the user's own planning intent is accepted: their words, the trip date,
 * the hours window, where the day starts, and an optional group id. Identity is
 * never taken from the body: `userId` (and the effective group) come from the
 * authenticated session. An unknown key is rejected, so a client cannot smuggle
 * `userId`, `groupId` overrides or a budget into the run.
 *
 * `hours` and `startingPoint` are required, not defaulted. The evaluator's
 * request model makes them mandatory (`travel-eval/README.md`,
 * `eval.mjs:296-313`), and the M6 rules cannot check the first travel leg or
 * the requested window without them: a missing value would have to be invented,
 * and an invented window is how an all-day plan used to look valid.
 */

export class PlanningRunRequestError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'PlanningRunRequestError';
  }
}

export interface PlanningRunInput {
  readonly prompt: string;
  readonly date: string;
  /** Echoed for the response; the session decides it, see the controller. */
  readonly groupId: string | null;
  /** Clock time `HH:MM`, Vietnam local time. */
  readonly hoursFrom: string;
  /** Clock time `HH:MM`, strictly after `hoursFrom`. */
  readonly hoursTo: string;
  /** The place id every day starts from. */
  readonly startingPoint: string;
  /**
   * An individual request's own amount, in whole VND.
   *
   * It is only accepted when no group is selected: with a group, the budget is
   * the group's persisted total, and a body amount must never look like it
   * could raise or replace it. Even for an individual request it is the user's
   * own stated limit, so it can only tighten the rules, never authorize more.
   */
  readonly amountVnd: number | null;
}

const KEYS = new Set([
  'prompt',
  'date',
  'groupId',
  'hoursFrom',
  'hoursTo',
  'startingPoint',
  'amountVnd',
]);

const ALLOWED = [...KEYS].join(', ');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function invalid(
  type: string,
  code: string,
  detail: string,
  field: string,
): PlanningRunRequestError {
  return new PlanningRunRequestError({
    status: 400,
    type,
    code,
    title: 'Bad Request',
    detail,
    extensions: { field },
  });
}

export function parsePlanningRunBody(body: unknown): PlanningRunInput {
  if (!isRecord(body)) {
    throw new PlanningRunRequestError({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
      title: 'Bad Request',
      detail: 'The request body must be a JSON object.',
    });
  }

  for (const key of Object.keys(body)) {
    if (!KEYS.has(key)) {
      throw new PlanningRunRequestError({
        status: 400,
        type: 'unknown-field',
        code: 'UNKNOWN_FIELD',
        title: 'Bad Request',
        detail: `Unknown field ${JSON.stringify(key)}. Allowed: ${ALLOWED}.`,
        extensions: { field: key },
      });
    }
  }

  const {
    prompt,
    date,
    groupId,
    hoursFrom,
    hoursTo,
    startingPoint,
    amountVnd,
  } = body;

  if (typeof prompt !== 'string' || prompt.trim() === '') {
    throw invalid(
      'invalid-prompt',
      'INVALID_PROMPT',
      'prompt must be a non-empty string.',
      'prompt',
    );
  }

  if (prompt.length > 2_000) {
    throw invalid(
      'invalid-prompt',
      'INVALID_PROMPT',
      'prompt must be at most 2000 characters.',
      'prompt',
    );
  }

  if (typeof date !== 'string' || !isRealDate(date)) {
    throw invalid(
      'invalid-date',
      'INVALID_DATE',
      'date must be a real calendar date, YYYY-MM-DD.',
      'date',
    );
  }

  if (
    groupId !== undefined &&
    (typeof groupId !== 'string' || groupId.trim() === '')
  ) {
    throw invalid(
      'invalid-group-id',
      'INVALID_GROUP_ID',
      'groupId must be a non-empty string when provided.',
      'groupId',
    );
  }

  if (!isClockTime(hoursFrom)) {
    throw invalid(
      'invalid-hours',
      'INVALID_HOURS',
      'hoursFrom must be a clock time, HH:MM.',
      'hoursFrom',
    );
  }

  if (!isClockTime(hoursTo)) {
    throw invalid(
      'invalid-hours',
      'INVALID_HOURS',
      'hoursTo must be a clock time, HH:MM.',
      'hoursTo',
    );
  }

  if (
    typeof startingPoint !== 'string' ||
    startingPoint.trim() === '' ||
    startingPoint.length > MAX_STARTING_POINT_LENGTH
  ) {
    throw invalid(
      'invalid-starting-point',
      'INVALID_STARTING_POINT',
      `startingPoint must be a place id of 1 to ${MAX_STARTING_POINT_LENGTH} characters.`,
      'startingPoint',
    );
  }

  if (amountVnd !== undefined && groupId !== undefined && groupId !== null) {
    throw invalid(
      'invalid-amount',
      'INVALID_AMOUNT',
      'amountVnd is only for an individual request: a group request is limited by the group budget.',
      'amountVnd',
    );
  }

  if (
    amountVnd !== undefined &&
    (typeof amountVnd !== 'number' ||
      !Number.isSafeInteger(amountVnd) ||
      amountVnd < 0)
  ) {
    throw invalid(
      'invalid-amount',
      'INVALID_AMOUNT',
      'amountVnd must be a whole number of VND, 0 or more.',
      'amountVnd',
    );
  }

  const window = { hoursFrom, hoursTo, startingPoint: startingPoint.trim() };
  const problem = requestWindowProblem(window);

  if (problem !== null) {
    throw invalid('invalid-hours', 'INVALID_HOURS', problem, 'hoursFrom');
  }

  return {
    prompt: prompt.trim(),
    date,
    groupId: (groupId as string | undefined) ?? null,
    hoursFrom,
    hoursTo,
    startingPoint: window.startingPoint,
    amountVnd: (amountVnd as number | undefined) ?? null,
  };
}
