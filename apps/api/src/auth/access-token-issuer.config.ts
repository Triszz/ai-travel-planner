import type { AccessTokenIssuer } from './access-token-issuer.js';

/**
 * Builds the issuer from environment variables:
 * `JWT_PRIVATE_KEY`, `JWT_ISSUER`, `JWT_AUDIENCE`, optional `JWT_ACCESS_TTL_SECONDS`.
 */
export async function createAccessTokenIssuerFromEnv(
  _env: Record<string, string | undefined>,
): Promise<AccessTokenIssuer> {
  throw new Error('not implemented');
}
