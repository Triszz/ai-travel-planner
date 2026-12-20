/**
 * Who may read the observability data.
 *
 * Telemetry is operationally sensitive: it shows how the service behaves and,
 * in aggregate, who is using it. Reading it is therefore not implied by being
 * signed in.
 *
 * The existing authorization is per-group (`owner`/`member`), and there is no
 * global role in the data model. Rather than inventing one in the database in
 * this phase, the operator set is explicit configuration: a comma-separated
 * list of user ids. The default is **nobody**, so a deployment that forgets to
 * configure it exposes nothing.
 *
 * This is a read-only capability. It grants no right to mutate a plan, start a
 * run or change configuration, and the observability controller has no such
 * route at all.
 */

import { Inject, Injectable } from '@nestjs/common';
import { CanActivate, ExecutionContext } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authentication.guard.js';
import { InvalidAccessTokenError } from '../auth/invalid-access-token.error.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';

/** The environment variable listing the operators, comma-separated. */
export const OBSERVABILITY_OPERATOR_IDS_ENV = 'OBSERVABILITY_OPERATOR_USER_IDS';

export const OPERATOR_DIRECTORY = Symbol('OPERATOR_DIRECTORY');

/** The read-only operator check, as a small interface so it is testable. */
export interface OperatorDirectory {
  isOperator(userId: string): boolean;
}

/** Parses the configured list. Blank entries are ignored, never guessed. */
export function parseOperatorIds(raw: string | undefined): readonly string[] {
  if (raw === undefined) {
    return [];
  }

  return [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ''),
    ),
  ].sort();
}

/** The directory from the environment: an exact match on a user id. */
export function createOperatorDirectory(
  raw: string | undefined,
): OperatorDirectory {
  const allowed = new Set(parseOperatorIds(raw));

  return { isOperator: (userId) => allowed.has(userId) };
}

/**
 * Allows only a configured operator.
 *
 * Authentication is checked first (the route also carries the authentication
 * guard), then the operator set. A signed-in non-operator gets `403`: they are
 * known, and not allowed.
 */
@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(
    @Inject(OPERATOR_DIRECTORY)
    private readonly operators: OperatorDirectory,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = request.user?.userId;

    if (!userId) {
      throw new InvalidAccessTokenError();
    }

    if (!this.operators.isOperator(userId)) {
      throw new ProblemDetailsException({
        status: 403,
        type: 'https://atp.example/problems/forbidden',
        code: 'FORBIDDEN',
        title: 'Forbidden',
        detail: 'This account may not read observability data.',
      });
    }

    return true;
  }
}
