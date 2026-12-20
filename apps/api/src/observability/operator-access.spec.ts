import { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { InvalidAccessTokenError } from '../auth/invalid-access-token.error.js';
import type { AuthenticatedRequest } from '../auth/authentication.guard.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  createOperatorDirectory,
  OperatorGuard,
  parseOperatorIds,
} from './operator-access.js';

function context(request: Partial<AuthenticatedRequest>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('operator access', () => {
  it('OA-01: nothing is configured by default, so nobody is an operator', () => {
    expect(parseOperatorIds(undefined)).toEqual([]);
    expect(createOperatorDirectory(undefined).isOperator('anyone')).toBe(false);
  });

  it('OA-02: the configured ids are trimmed, de-duplicated and sorted', () => {
    expect(parseOperatorIds(' b , a ,, b ')).toEqual(['a', 'b']);
  });

  it('OA-03: an empty variable exposes nothing', () => {
    expect(createOperatorDirectory('   ').isOperator('')).toBe(false);
  });

  it('OA-04: an operator passes', () => {
    const guard = new OperatorGuard(createOperatorDirectory('op-1'));

    expect(guard.canActivate(context({ user: { userId: 'op-1' } }))).toBe(true);
  });

  it('OA-05: a signed-in non-operator is forbidden, not unauthenticated', () => {
    const guard = new OperatorGuard(createOperatorDirectory('op-1'));

    expect(() =>
      guard.canActivate(context({ user: { userId: 'user-2' } })),
    ).toThrow(ProblemDetailsException);

    try {
      guard.canActivate(context({ user: { userId: 'user-2' } }));
    } catch (error) {
      expect((error as ProblemDetailsException).status).toBe(403);
    }
  });

  it('OA-06: no identity is rejected as unauthenticated', () => {
    const guard = new OperatorGuard(createOperatorDirectory('op-1'));

    expect(() => guard.canActivate(context({}))).toThrow(
      InvalidAccessTokenError,
    );
  });

  it('OA-07: the match is exact, not a prefix', () => {
    const guard = new OperatorGuard(createOperatorDirectory('op-1'));

    expect(() =>
      guard.canActivate(context({ user: { userId: 'op-1-extra' } })),
    ).toThrow(ProblemDetailsException);
  });
});
