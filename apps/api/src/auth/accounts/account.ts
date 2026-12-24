import type { AccountType, AdminRole } from '../../generated/prisma/enums.js';

export const ACCOUNT_PROVISIONING_SECRET_ENV = 'ACCOUNT_PROVISIONING_SECRET';

/** Who the server knows the caller to be, from stored account data. */
export interface AccountIdentity {
  readonly id: string;
  readonly accountType: AccountType;
  readonly adminRole: AdminRole;
}

export interface AccountProvisioningInput {
  readonly email: string;
  readonly password: string;
  readonly displayName: string;
  readonly accountType: AccountType;
  readonly adminRole: AdminRole;
  /** Compared only on the server; never part of a stored account. */
  readonly secret: string | undefined;
}

export interface ProvisionedAccount {
  readonly userId: string;
  readonly displayName: string;
}

/** Stored account lookup for authorization checks. */
export interface AccountDirectory {
  findAccount(userId: string): Promise<AccountIdentity | null>;
}

/** Creates privileged accounts through a server-controlled path only. */
export interface AccountProvisioning {
  create(input: AccountProvisioningInput): Promise<ProvisionedAccount>;
}

/** Server-side comparison of the provisioning secret. */
export interface UserSecretVerifier {
  check(secret: string | undefined): boolean;
}

export const ACCOUNT_DIRECTORY = Symbol('ACCOUNT_DIRECTORY');
export const ACCOUNT_PROVISIONING = Symbol('ACCOUNT_PROVISIONING');
export const ACCOUNT_SECRET_VERIFIER = Symbol('ACCOUNT_SECRET_VERIFIER');
