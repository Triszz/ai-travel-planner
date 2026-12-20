import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  INTEREST_VOCABULARY,
  MAX_INTERESTS,
  type Interest,
} from './interests.js';

export interface UpdateInterestsInput {
  readonly interests: readonly Interest[];
}

function invalidBody(detail: string): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
    extensions: { field: 'interests' },
  });
}

/**
 * Validates `PATCH /me/profile`.
 *
 * The body is an object with exactly one known field. Anything else is
 * rejected rather than ignored: this endpoint writes a member's own profile,
 * and silently dropping a field a client believed it set is worse than a 400.
 * Each element must be a known interest, and duplicates are refused instead of
 * de-duplicated, so what is stored is exactly what was sent.
 */
export function parseUpdateInterestsBody(body: unknown): UpdateInterestsInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidBody('The request body must be a JSON object.');
  }

  const object = body as Record<string, unknown>;
  const unknown = Object.keys(object).filter((key) => key !== 'interests');

  if (unknown.length > 0) {
    throw invalidBody(`Unknown field(s): ${unknown.join(', ')}.`);
  }

  const raw = object.interests;

  if (!Array.isArray(raw)) {
    throw invalidBody('"interests" must be an array of strings.');
  }

  if (raw.length > MAX_INTERESTS) {
    throw invalidBody(
      `"interests" must contain at most ${MAX_INTERESTS} values.`,
    );
  }

  const known = new Set<string>(INTEREST_VOCABULARY);
  const seen = new Set<string>();
  const interests: Interest[] = [];

  for (const value of raw as unknown[]) {
    if (typeof value !== 'string') {
      throw invalidBody('Every value of "interests" must be a string.');
    }

    if (!known.has(value)) {
      throw invalidBody(
        `"${value}" is not a known interest. Allowed: ${INTEREST_VOCABULARY.join(', ')}.`,
      );
    }

    if (seen.has(value)) {
      throw invalidBody(`"${value}" appears more than once.`);
    }

    seen.add(value);
    interests.push(value as Interest);
  }

  return { interests };
}
