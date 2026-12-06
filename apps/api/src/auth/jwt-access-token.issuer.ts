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

  async issue(_userId: string): Promise<IssuedAccessToken> {
    void this.options;
    throw new Error('not implemented');
  }
}
