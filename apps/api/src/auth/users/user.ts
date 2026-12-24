import type { AdminRole, AccountType } from '../../generated/prisma/enums.js';

export interface User {
  id: string;
  /** Trimmed and lower-cased. */
  email: string;
  displayName: string;
  /** `salt:hash`, both hex. Never returned by the API. */
  passwordHash: string;
  /** Server-owned: MEMBER for normal registration, BUSINESS when provisioned. */
  accountType: AccountType;
  /** Server-owned: independent moderation capability, ADMIN only when granted. */
  adminRole: AdminRole;
  createdAt: Date;
}

export type NewUser = Pick<User, 'email' | 'displayName' | 'passwordHash'> &
  Partial<Pick<User, 'accountType' | 'adminRole'>>;
