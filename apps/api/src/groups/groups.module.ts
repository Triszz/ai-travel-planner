import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import type { UserDirectory } from '../auth/users/user-directory.js';
import { USER_REPOSITORY } from '../auth/users/user.repository.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { GROUP_STORE, type GroupStore } from './group.store.js';
import { GroupsController } from './groups.controller.js';
import { GroupsService } from './groups.service.js';
import { PrismaGroupStore } from './prisma-group.store.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [GroupsController],
  providers: [
    {
      provide: GROUP_STORE,
      useFactory: (provider: PrismaClientProvider): GroupStore =>
        new PrismaGroupStore(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: GroupsService,
      useFactory: (groups: GroupStore, users: UserDirectory) =>
        new GroupsService({ groups, users }),
      inject: [GROUP_STORE, USER_REPOSITORY],
    },
  ],
})
export class GroupsModule {}
