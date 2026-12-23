import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { ACCOUNT_PROVISIONING } from '../auth/accounts/account.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PrismaPostRepository } from './prisma-post.repository.js';
import { CapabilitiesController } from './capabilities.controller.js';
import { PostsController } from './posts.controller.js';
import { PostsService } from './posts.service.js';
import { POST_REPOSITORY } from './post.repository.js';

/** Posts, likes and comments on one shared, non-personalised feed. */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [PostsController, CapabilitiesController],
  providers: [
    {
      provide: POST_REPOSITORY,
      useFactory: (provider: PrismaClientProvider) =>
        new PrismaPostRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: PostsService,
      useFactory: (
        posts: PrismaPostRepository,
        accounts: {
          findAccount(
            userId: string,
          ): Promise<
            import('../auth/accounts/account.js').AccountIdentity | null
          >;
        },
      ) => new PostsService({ posts, accounts }),
      inject: [POST_REPOSITORY, ACCOUNT_PROVISIONING],
    },
  ],
})
export class PostsModule {}
