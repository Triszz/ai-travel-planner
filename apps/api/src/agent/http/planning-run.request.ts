import type { ProblemDetailsExceptionOptions } from '../../common/http/problem-details.exception.js';

/**
 * The request body of a planning run.
 *
 * Only the user's own words, a date, and an optional group id are accepted.
 * Identity is never taken from the body: `userId` (and the effective group)
 * come from the authenticated session. An unknown key is rejected, so a client
 * cannot smuggle `userId`, `groupId` overrides or a budget into the run.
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
}

const KEYS = new Set(['prompt', 'date', 'groupId']);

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
        detail: `Unknown field ${JSON.stringify(key)}. Allowed: prompt, date, groupId.`,
        extensions: { field: key },
      });
    }
  }

  const { prompt, date, groupId } = body;

  if (typeof prompt !== 'string' || prompt.trim() === '') {
    throw new PlanningRunRequestError({
      status: 400,
      type: 'invalid-prompt',
      code: 'INVALID_PROMPT',
      title: 'Bad Request',
      detail: 'prompt must be a non-empty string.',
      extensions: { field: 'prompt' },
    });
  }

  if (prompt.length > 2_000) {
    throw new PlanningRunRequestError({
      status: 400,
      type: 'invalid-prompt',
      code: 'INVALID_PROMPT',
      title: 'Bad Request',
      detail: 'prompt must be at most 2000 characters.',
      extensions: { field: 'prompt' },
    });
  }

  if (typeof date !== 'string' || !isRealDate(date)) {
    throw new PlanningRunRequestError({
      status: 400,
      type: 'invalid-date',
      code: 'INVALID_DATE',
      title: 'Bad Request',
      detail: 'date must be a real calendar date, YYYY-MM-DD.',
      extensions: { field: 'date' },
    });
  }

  if (
    groupId !== undefined &&
    (typeof groupId !== 'string' || groupId.trim() === '')
  ) {
    throw new PlanningRunRequestError({
      status: 400,
      type: 'invalid-group-id',
      code: 'INVALID_GROUP_ID',
      title: 'Bad Request',
      detail: 'groupId must be a non-empty string when provided.',
      extensions: { field: 'groupId' },
    });
  }

  return {
    prompt: prompt.trim(),
    date,
    groupId: (groupId as string | undefined) ?? null,
  };
}
