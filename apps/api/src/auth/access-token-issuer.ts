export const ACCESS_TOKEN_ISSUER = Symbol('ACCESS_TOKEN_ISSUER');

export interface IssuedAccessToken {
  accessToken: string;
  /** Lifetime in seconds. */
  expiresIn: number;
}

export interface AccessTokenIssuer {
  issue(userId: string): Promise<IssuedAccessToken>;
}
