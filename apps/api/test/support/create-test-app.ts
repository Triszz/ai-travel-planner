import { Test } from '@nestjs/testing';

import { AppModule } from '../../src/app.module.js';
import { ACCESS_TOKEN_VERIFIER } from '../../src/auth/access-token-verifier.js';
import { InvalidAccessTokenError } from '../../src/auth/invalid-access-token.error.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { configureApp } from '../../src/configure-app.js';

export async function createTestApp() {
  // The one group store of the application, in memory for the HTTP tests.
  // Groups, drafts and Save all read it, so a group created through the API
  // is the group a plan is checked against.
  const groupStore = new InMemoryGroupStore();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ACCESS_TOKEN_VERIFIER)
    .useValue({
      async verify(token: string): Promise<{ userId: string }> {
        const users: Record<string, string> = {
          'valid-test-token': 'test-user',
          'owner-token': 'owner-user',
          'member-token': 'member-user',
          'stranger-token': 'stranger-user',
        };

        const userId = users[token];

        if (!userId) {
          throw new InvalidAccessTokenError();
        }

        return { userId };
      },
    })
    .overrideProvider(GROUP_STORE)
    .useValue(groupStore)
    .compile();

  const app = moduleFixture.createNestApplication({
    rawBody: true,
  });

  configureApp(app);

  await app.init();

  return app;
}
