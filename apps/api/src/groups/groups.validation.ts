import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { MAX_AMOUNT_VND } from './group.js';

export interface CreateGroupInput {
  name: string;
  totalBudgetVnd: number;
}

export interface UpdateGroupInput {
  totalBudgetVnd: number;
}

export interface MemberCapInput {
  spendingCapVnd: number | null;
}

const MAX_NAME_LENGTH = 80;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function invalidBody(detail: string): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
  });
}

/** A group id that is not a UUID can never exist, so it is simply "not found". */
export function isGroupId(value: string): boolean {
  return UUID.test(value);
}

/** True for a request with no body at all (or an empty JSON object). */
export function isEmptyBody(body: unknown): boolean {
  return (
    body === undefined ||
    (typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      Object.keys(body).length === 0)
  );
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidBody('The request body must be a JSON object.');
  }

  return body as Record<string, unknown>;
}

function parseTotal(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_AMOUNT_VND
  ) {
    throw invalidBody(
      `"totalBudgetVnd" must be a whole number of VND from 1 to ${MAX_AMOUNT_VND}.`,
    );
  }

  return value;
}

/** Returns only the known fields; anything else in the body is ignored. */
export function parseCreateGroupBody(body: unknown): CreateGroupInput {
  const object = asObject(body);

  if (typeof object.name !== 'string') {
    throw invalidBody('"name" must be a string.');
  }

  const name = object.name.trim();

  if (
    Array.from(name).length < 1 ||
    Array.from(name).length > MAX_NAME_LENGTH
  ) {
    throw invalidBody(
      `"name" must be between 1 and ${MAX_NAME_LENGTH} characters.`,
    );
  }

  return { name, totalBudgetVnd: parseTotal(object.totalBudgetVnd) };
}

export function parseUpdateGroupBody(body: unknown): UpdateGroupInput {
  return { totalBudgetVnd: parseTotal(asObject(body).totalBudgetVnd) };
}

/** `{ spendingCapVnd }`: an integer from 0 to the limit, or null to clear it. */
export function parseCapBody(body: unknown): MemberCapInput {
  const { spendingCapVnd } = asObject(body);

  if (spendingCapVnd === null) {
    return { spendingCapVnd: null };
  }

  if (
    typeof spendingCapVnd !== 'number' ||
    !Number.isInteger(spendingCapVnd) ||
    spendingCapVnd < 0 ||
    spendingCapVnd > MAX_AMOUNT_VND
  ) {
    throw invalidBody(
      `"spendingCapVnd" must be a whole number of VND from 0 to ${MAX_AMOUNT_VND}, or null.`,
    );
  }

  return { spendingCapVnd };
}
