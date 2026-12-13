import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import type { UserDirectory } from '../auth/users/user-directory.js';
import { USER_REPOSITORY } from '../auth/users/user.repository.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { GROUP_STORE, type GroupStore } from './group.store.js';
import { CLOCK, systemClock, type Clock } from '../common/clock.js';
import { GroupsController } from './groups.controller.js';
import { GroupsService } from './groups.service.js';
import { INVITE_STORE, type InviteStore } from './invite.store.js';
import {
  AcceptInviteController,
  GroupInvitesController,
} from './invites.controller.js';
import { InvitesService } from './invites.service.js';
import { PrismaGroupStore } from './prisma-group.store.js';
import { PrismaInviteStore } from './prisma-invite.store.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [
    GroupsController,
    GroupInvitesController,
    AcceptInviteController,
  ],
  providers: [
    {
      provide: GROUP_STORE,
      useFactory: (provider: PrismaClientProvider): GroupStore =>
        new PrismaGroupStore(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: INVITE_STORE,
      useFactory: (provider: PrismaClientProvider): InviteStore =>
        new PrismaInviteStore(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    { provide: CLOCK, useValue: systemClock },
    {
      provide: InvitesService,
      useFactory: (
        groups: GroupStore,
        invites: InviteStore,
        users: UserDirectory,
        clock: Clock,
      ) => new InvitesService({ groups, invites, users, clock }),
      inject: [GROUP_STORE, INVITE_STORE, USER_REPOSITORY, CLOCK],
    },
    {
      provide: GroupsService,
      useFactory: (groups: GroupStore, users: UserDirectory) =>
        new GroupsService({ groups, users }),
      inject: [GROUP_STORE, USER_REPOSITORY],
    },
  ],
  // Read by the agent module, which builds its tools from the same stores.
  exports: [GROUP_STORE],
})
export class GroupsModule {}
