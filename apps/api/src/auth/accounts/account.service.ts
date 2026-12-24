import { Injectable } from '@nestjs/common';

import type { ProblemDetailsExceptionOptions } from '../../common/http/problem-details.exception.js';
import type { PasswordHasher } from '../password-hasher.js';
import type { User } from '../users/user.js';
import type { UserRepository } from '../users/user.repository.js';
import type {
  AccountIdentity,
  AccountProvisioningInput,
  ProvisionedAccount,
  UserSecretVerifier,
} from './account.js';

/** The stored-user lookup, narrow enough to fake in a unit test. */
export interface AccountUserReader {
  findByIds(ids: string[]): Promise<User[]>;
}

function forbidden(): ProblemDetailsExceptionOptions {
  return {
    status: 403,
    type: 'forbidden',
    code: 'FORBIDDEN',
    title: 'Forbidden',
    detail: 'This account may not provision privileged accounts.',
  };
}

function conflict(): ProblemDetailsExceptionOptions {
  return {
    status: 409,
    type: 'email-taken',
    code: 'EMAIL_TAKEN',
    title: 'Conflict',
    detail: 'An account with this email already exists.',
  };
}

/** Thrown with `.problem` so the controller can map it to problem details. */
class ProvisioningError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'ProvisioningError';
  }
}

@Injectable()
export class AccountService {
  constructor(
    private readonly users: UserRepository & AccountUserReader,
    private readonly hasher: PasswordHasher,
    private readonly secrets: UserSecretVerifier,
  ) {}

  async findAccount(userId: string): Promise<AccountIdentity | null> {
    const rows = await this.users.findByIds([userId]);
    const user = rows[0];

    if (!user) {
      return null;
    }

    return {
      id: user.id,
      accountType: user.accountType,
      adminRole: user.adminRole,
    };
  }

  async create(input: AccountProvisioningInput): Promise<ProvisionedAccount> {
    return this.createWithRoles(input);
  }

  /** Provision with explicit roles; only the guarded controller may call it. */
  async createWithRoles(
    input: AccountProvisioningInput,
  ): Promise<ProvisionedAccount> {
    const passwordHash = await this.hasher.hash(input.password);

    if (!this.secrets.check(input.secret)) {
      throw new ProvisioningError(forbidden());
    }

    try {
      const user = await this.users.create({
        email: input.email,
        displayName: input.displayName,
        passwordHash,
        accountType: input.accountType,
        adminRole: input.adminRole,
      });

      return { userId: user.id, displayName: user.displayName };
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        error.name === 'EmailAlreadyExistsError'
      ) {
        throw new ProvisioningError(conflict());
      }

      throw error;
    }
  }
}

export function isProvisioningError(
  error: unknown,
): error is ProvisioningError {
  return error instanceof ProvisioningError;
}
