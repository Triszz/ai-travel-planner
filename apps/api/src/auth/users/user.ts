export interface User {
  id: string;
  /** Trimmed and lower-cased. */
  email: string;
  displayName: string;
  /** `salt:hash`, both hex. Never returned by the API. */
  passwordHash: string;
  createdAt: Date;
}

export type NewUser = Pick<User, 'email' | 'displayName' | 'passwordHash'>;
