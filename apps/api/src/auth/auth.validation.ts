import { ProblemDetailsException } from '../common/http/problem-details.exception.js';

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_DISPLAY_NAME_LENGTH = 50;
const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function invalidBody(detail: string): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
  });
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidBody('The request body must be a JSON object.');
  }

  return body as Record<string, unknown>;
}

/** Length in characters (code points), so an emoji counts as one. */
function length(value: string): number {
  return Array.from(value).length;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];

  if (typeof value !== 'string') {
    throw invalidBody(`"${field}" must be a string.`);
  }

  return value;
}

function parseEmail(body: Record<string, unknown>, checkFormat: boolean) {
  const email = requireString(body, 'email').trim().toLowerCase();

  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) {
    throw invalidBody(
      `"email" must be between 1 and ${MAX_EMAIL_LENGTH} characters.`,
    );
  }

  if (checkFormat && !EMAIL_FORMAT.test(email)) {
    throw invalidBody('"email" must be a valid email address.');
  }

  return email;
}

function parsePassword(body: Record<string, unknown>, min: number) {
  const password = requireString(body, 'password');
  const size = length(password);

  if (size < min || size > MAX_PASSWORD_LENGTH) {
    throw invalidBody(
      `"password" must be between ${min} and ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }

  return password;
}

/** Returns only the known fields; anything else in the body is ignored. */
export function parseRegisterBody(body: unknown): RegisterInput {
  const object = asObject(body);
  const email = parseEmail(object, true);
  const password = parsePassword(object, MIN_PASSWORD_LENGTH);
  const displayName = requireString(object, 'displayName').trim();

  if (
    length(displayName) < 1 ||
    length(displayName) > MAX_DISPLAY_NAME_LENGTH
  ) {
    throw invalidBody(
      `"displayName" must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters.`,
    );
  }

  return { email, password, displayName };
}

/**
 * The email format is not checked on login, so an unknown address is a 401,
 * the same as a wrong password, and not a 400.
 */
export function parseLoginBody(body: unknown): LoginInput {
  const object = asObject(body);

  return {
    email: parseEmail(object, false),
    password: parsePassword(object, 1),
  };
}
