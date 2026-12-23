import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';

import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../users/user.repository.js';
import {
  ACCOUNT_PROVISIONING,
  ACCOUNT_SECRET_VERIFIER,
  type AccountProvisioningInput,
  type UserSecretVerifier,
} from './account.js';
import {
  AccountRequestError,
  parseProvisioningBody,
} from './account.request.js';
import { AccountService, isProvisioningError } from './account.service.js';

/**
 * Server-controlled account provisioning.
 *
 * A secret configured on the API is the only way to create a BUSINESS account
 * or grant ADMIN. The ordinary register endpoint cannot pass a role: it
 * ignores unknown fields and always creates MEMBER/NONE.
 */
@Controller('accounts')
export class AccountsController {
  constructor(
    @Inject(ACCOUNT_PROVISIONING)
    private readonly accounts: AccountService,
    @Inject(ACCOUNT_SECRET_VERIFIER)
    private readonly secrets: UserSecretVerifier,
    @Inject(USER_REPOSITORY)
    private readonly users: UserRepository,
  ) {}

  @Post('provision')
  @HttpCode(201)
  async provision(@Body() body: unknown) {
    let input: AccountProvisioningInput;

    try {
      input = parseProvisioningBody(body);
    } catch (error) {
      if (error instanceof AccountRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    try {
      return await this.accounts.create(input);
    } catch (error) {
      if (isProvisioningError(error)) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }
  }
}
