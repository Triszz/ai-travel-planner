import { Test } from '@nestjs/testing';

import { AppModule } from '../../src/app.module.js';
import { ACCESS_TOKEN_VERIFIER } from '../../src/auth/access-token-verifier.js';
import { InvalidAccessTokenError } from '../../src/auth/invalid-access-token.error.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { PLAN_RULE_SOURCES } from '../../src/plans/repositories/repository.tokens.js';
import type { PlanRuleSources } from '../../src/plans/domain/plan-validator.js';
import { configureApp } from '../../src/configure-app.js';

/**
 * The HTTP test application.
 *
 * `ruleSources` replaces the M6 rule lookups (places, travel time, rain) when
 * a test needs controlled data; the real `DefaultPlanValidator` still runs.
 * The Save suites pass the synthetic places their schedules name, so Save is
 * exercised end to end without a database.
 */
export async function createTestApp(
  options: { readonly ruleSources?: PlanRuleSources } = {},
) {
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
    .overrideProvider(PLAN_RULE_SOURCES)
    .useValue(options.ruleSources ?? createDefaultRuleSources())
    .compile();

  const app = moduleFixture.createNestApplication({
    rawBody: true,
  });

  configureApp(app);

  await app.init();

  return app;
}

/**
 * The fallback rule sources: no place is known, no route is known and no rain
 * value is known.
 *
 * That is the honest default for a test that did not ask for controlled data:
 * the M6 rules then report a violation instead of silently passing. A suite
 * that saves a plan supplies its own sources through `ruleSources`.
 */
function createDefaultRuleSources(): PlanRuleSources {
  return {
    findPlace: async () => null,
    travelMinutes: async () => null,
    rainAt: async () => null,
  };
}
