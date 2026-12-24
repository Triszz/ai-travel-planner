import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import {
  MEMBER_PROFILE_REPOSITORY,
  type MemberProfileRepository,
} from './member-profile.repository.js';
import { PrismaMemberProfileRepository } from './prisma-member-profile.repository.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';

/**
 * The member profile module.
 *
 * The repository is exported as well as the module's own service, because the
 * agent module wires the same store into `get_profile`: one persistence path,
 * not a second one for the model.
 */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ProfileController],
  providers: [
    {
      provide: MEMBER_PROFILE_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): MemberProfileRepository =>
        new PrismaMemberProfileRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: ProfileService,
      useFactory: (profiles: MemberProfileRepository) =>
        new ProfileService({ profiles }),
      inject: [MEMBER_PROFILE_REPOSITORY],
    },
  ],
  exports: [MEMBER_PROFILE_REPOSITORY],
})
export class ProfileModule {}
