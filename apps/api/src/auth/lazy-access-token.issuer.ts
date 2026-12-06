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
  private loading: Promise<AccessTokenIssuer> | undefined;

  constructor(private readonly load: () => Promise<AccessTokenIssuer>) {}

  async warmUp(): Promise<void> {
    await this.resolve();
  }

  async issue(userId: string): Promise<IssuedAccessToken> {
    return (await this.resolve()).issue(userId);
  }

  private resolve(): Promise<AccessTokenIssuer> {
    if (!this.loading) {
      // A failed load is forgotten, so the next call tries again.
      this.loading = this.load().catch((error: unknown) => {
        this.loading = undefined;
        throw error;
      });
    }

    return this.loading;
  }
}
