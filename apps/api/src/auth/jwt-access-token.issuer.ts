import { SignJWT } from 'jose';

import type {
  AccessTokenIssuer,
  IssuedAccessToken,
} from './access-token-issuer.js';

export interface JwtAccessTokenIssuerOptions {
  privateKey: CryptoKey;
  issuer: string;
  audience: string;
  ttlSeconds: number;
  /** Clock, injected so tests do not depend on real time. */
  now?: () => Date;
}

export class JwtAccessTokenIssuer implements AccessTokenIssuer {
  constructor(private readonly options: JwtAccessTokenIssuerOptions) {}

  async issue(userId: string): Promise<IssuedAccessToken> {
    if (userId.trim().length === 0) {
      throw new Error('Cannot issue a token for an empty user id');
    }

    const { privateKey, issuer, audience, ttlSeconds, now } = this.options;
    const issuedAt = Math.floor((now?.() ?? new Date()).getTime() / 1000);

    // Only the standard claims: no email, no name.
    const accessToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(userId)
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + ttlSeconds)
      .sign(privateKey);

    return { accessToken, expiresIn: ttlSeconds };
  }
}
