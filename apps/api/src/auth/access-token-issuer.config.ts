import { importPKCS8 } from 'jose';

import type { AccessTokenIssuer } from './access-token-issuer.js';
import { JwtAccessTokenIssuer } from './jwt-access-token.issuer.js';

const DEFAULT_TTL_SECONDS = 43_200; // 12 hours
const MAX_TTL_SECONDS = 604_800; // 7 days

function parseTtl(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_TTL_SECONDS;
  }

  const ttl = /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;

  if (!Number.isSafeInteger(ttl) || ttl > MAX_TTL_SECONDS) {
    throw new Error(
      `JWT_ACCESS_TTL_SECONDS must be a whole number of seconds from 1 to ${MAX_TTL_SECONDS}`,
    );
  }

  return ttl;
}

/**
 * Builds the issuer from environment variables:
 * `JWT_PRIVATE_KEY`, `JWT_ISSUER`, `JWT_AUDIENCE`, optional `JWT_ACCESS_TTL_SECONDS`.
 *
 * Error messages name the variable and never contain its value.
 */
export async function createAccessTokenIssuerFromEnv(
  env: Record<string, string | undefined>,
): Promise<AccessTokenIssuer> {
  const privateKeyValue = env.JWT_PRIVATE_KEY;
  const issuer = env.JWT_ISSUER;
  const audience = env.JWT_AUDIENCE;

  const missing = [
    ['JWT_PRIVATE_KEY', privateKeyValue],
    ['JWT_ISSUER', issuer],
    ['JWT_AUDIENCE', audience],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0 || !privateKeyValue || !issuer || !audience) {
    throw new Error(
      `Missing required JWT configuration: ${missing.join(', ')}`,
    );
  }

  const ttlSeconds = parseTtl(env.JWT_ACCESS_TTL_SECONDS);

  let privateKey: CryptoKey;

  try {
    privateKey = await importPKCS8(
      privateKeyValue.replace(/\\n/g, '\n'),
      'RS256',
    );
  } catch {
    throw new Error('JWT_PRIVATE_KEY is not a valid PKCS#8 RSA private key');
  }

  return new JwtAccessTokenIssuer({
    privateKey,
    issuer,
    audience,
    ttlSeconds,
  });
}
