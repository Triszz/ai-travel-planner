import type {
  AccessTokenIssuer,
  IssuedAccessToken,
} from './access-token-issuer.js';

/**
 * Builds the real issuer on first use, not when the module is created, so an
 * application (and every test) that never issues a token boots without a
 * signing key. `warmUp()` lets `main.ts` fail fast in a real deployment.
 */
export class LazyAccessTokenIssuer implements AccessTokenIssuer {
  constructor(private readonly load: () => Promise<AccessTokenIssuer>) {}

  async warmUp(): Promise<void> {
    void this.load;
    throw new Error('not implemented');
  }

  async issue(_userId: string): Promise<IssuedAccessToken> {
    void this.load;
    throw new Error('not implemented');
  }
}
