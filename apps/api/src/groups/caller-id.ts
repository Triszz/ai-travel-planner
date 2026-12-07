import type { AuthenticatedRequest } from '../auth/authentication.guard.js';
import { InvalidAccessTokenError } from '../auth/invalid-access-token.error.js';

/** The caller always comes from the verified token, never from the request. */
export function callerId(request: AuthenticatedRequest): string {
  const userId = request.user?.userId;

  if (!userId) {
    throw new InvalidAccessTokenError();
  }

  return userId;
}
