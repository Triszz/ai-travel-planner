import type { ProblemDetailsExceptionOptions } from '../../common/http/problem-details.exception.js';
import type { AccountProvisioningInput } from './account.js';

export class AccountRequestError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'AccountRequestError';
  }
}

const KEYS = new Set([
  'email',
  'password',
  'displayName',
  'accountType',
  'adminRole',
  'secret',
]);

const ACCOUNT_TYPES = new Set(['MEMBER', 'BUSINESS']);
const ADMIN_ROLES = new Set(['NONE', 'ADMIN']);

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 128;
const MAX_DISPLAY_NAME_LENGTH = 50;
const MIN_PASSWORD_LENGTH = 8;
const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function invalid(detail: string, field: string): AccountRequestError {
  return new AccountRequestError({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
    extensions: { field },
  });
}

function length(value: string): number {
  return Array.from(value).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses a privileged-account provisioning request.
 *
 * The account type and admin role are explicit here because this endpoint
 * exists to create the three account kinds the product brief requires. It is
 * protected by a server secret and is not reachable from registration.
 */
export function parseProvisioningBody(body: unknown): AccountProvisioningInput {
  if (!isRecord(body)) {
    throw invalid('The request body must be a JSON object.', 'body');
  }

  for (const key of Object.keys(body)) {
    if (!KEYS.has(key)) {
      throw invalid(`Unknown field ${JSON.stringify(key)}.`, key);
    }
  }

  if (
    typeof body.email !== 'string' ||
    body.email.trim().length === 0 ||
    body.email.trim().length > MAX_EMAIL_LENGTH ||
    !EMAIL_FORMAT.test(body.email.trim())
  ) {
    throw invalid('"email" must be a valid email address.', 'email');
  }

  if (
    typeof body.password !== 'string' ||
    length(body.password) < MIN_PASSWORD_LENGTH ||
    length(body.password) > MAX_PASSWORD_LENGTH
  ) {
    throw invalid(
      `"password" must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
      'password',
    );
  }

  if (
    typeof body.displayName !== 'string' ||
    length(body.displayName.trim()) < 1 ||
    length(body.displayName.trim()) > MAX_DISPLAY_NAME_LENGTH
  ) {
    throw invalid(
      `"displayName" must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters.`,
      'displayName',
    );
  }

  if (!ACCOUNT_TYPES.has(body.accountType as string)) {
    throw invalid('"accountType" must be MEMBER or BUSINESS.', 'accountType');
  }

  if (!ADMIN_ROLES.has(body.adminRole as string)) {
    throw invalid('"adminRole" must be NONE or ADMIN.', 'adminRole');
  }

  return {
    email: body.email.trim().toLowerCase(),
    password: body.password,
    displayName: body.displayName.trim(),
    accountType: body.accountType as AccountProvisioningInput['accountType'],
    adminRole: body.adminRole as AccountProvisioningInput['adminRole'],
    secret: typeof body.secret === 'string' ? body.secret : undefined,
  };
}
