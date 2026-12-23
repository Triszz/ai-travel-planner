import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { ACCOUNT_PROVISIONING } from '../auth/accounts/account.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { CompanionsController } from './companions.controller.js';
import { CompanionsService } from './companions.service.js';
import { COMPANION_REPOSITORY } from './companion.repository.js';
import type { CompanionRepository } from './companion.repository.js';
import { PrismaCompanionRepository } from './prisma-companion.repository.js';

/**
 * Travel Companions: opt-in matching, blocking and reporting (PA#5 S10).
 *
 * It reads interests through `MemberProfile` and identities through `User`, both
 * of which the profile and auth modules already own; nothing is duplicated here.
 * The admin role comes from the account service, the same lookup the posts
 * moderation queue uses.
 */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [CompanionsController],
  providers: [
    {
      provide: COMPANION_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): CompanionRepository =>
        new PrismaCompanionRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: CompanionsService,
      useFactory: (
        companions: CompanionRepository,
        accounts: {
          findAccount(userId: string): Promise<{
            readonly id: string;
            readonly adminRole: string;
          } | null>;
        },
      ) => new CompanionsService({ companions, accounts }),
      inject: [COMPANION_REPOSITORY, ACCOUNT_PROVISIONING],
    },
  ],
  exports: [COMPANION_REPOSITORY],
})
export class CompanionsModule {}
