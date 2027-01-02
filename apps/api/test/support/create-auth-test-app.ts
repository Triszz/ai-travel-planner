import { Test } from '@nestjs/testing';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';

import { AppModule } from '../../src/app.module.js';
import { InMemoryPostRepository } from '../../src/posts/in-memory-post.repository.js';
import { POST_REPOSITORY } from '../../src/posts/post.repository.js';
import { InMemoryUserRepository } from '../../src/auth/users/in-memory-user.repository.js';
import { USER_REPOSITORY } from '../../src/auth/users/user.repository.js';
import { CLOCK } from '../../src/common/clock.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryInviteStore } from '../../src/groups/in-memory-invite.store.js';
import { INVITE_STORE } from '../../src/groups/invite.store.js';
import { TestClock } from './test-clock.js';
import { fixtureWeatherProvider } from './weather.js';
import { WEATHER_PROVIDER } from '../../src/weather/weather-provider.js';
import { configureApp } from '../../src/configure-app.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryPlanRepository } from '../../src/plans/repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPlanRevisionRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPublicationRepository } from '../../src/plans/repositories/in-memory/in-memory-publication.repository.js';
import { InMemoryPlanEditorRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-editor.repository.js';
import { InMemoryPricedItemProvider } from '../../src/plans/repositories/in-memory/in-memory-priced-item.provider.js';
import { PRICED_ITEM_PROVIDER } from '../../src/plans/domain/priced-item-provider.js';
import { InMemoryMemberProfileRepository } from '../../src/profile/in-memory-member-profile.repository.js';
import { MEMBER_PROFILE_REPOSITORY } from '../../src/profile/member-profile.repository.js';
import { InMemoryPlanningRunRepository } from '../../src/planning-runs/in-memory-planning-run.repository.js';
import { PLANNING_RUN_REPOSITORY } from '../../src/planning-runs/planning-run.repository.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryIdempotencyRepository,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  BUDGET_PERSISTENCE_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import {
  PLAN_EDITOR_REPOSITORY,
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from '../../src/plans/repositories/repository.tokens.js';

const JWT_ENV_NAMES = [
  'JWT_PUBLIC_KEY',
  'JWT_PRIVATE_KEY',
  'JWT_ISSUER',
  'JWT_AUDIENCE',
  'JWT_ACCESS_TTL_SECONDS',
] as const;

/**
 * The variables that decide where observability data lives.
 *
 * They are pinned to the file backend for the length of a test app, because
 * this harness has no database. Without the pin, a developer or CI machine
 * that exports `DATABASE_URL` silently switches the whole observability module
 * to the PostgreSQL stores: a spec that seeds a JSONL fixture then reads from
 * an unrelated (often migrated-but-empty) database and fails on exactly the
 * data it wrote. The backend is decided from `process.env` inside the module
 * factories, so it has to be pinned before the module compiles.
 */
const OBSERVABILITY_ENV_NAMES = [
  'OBSERVABILITY_STORAGE',
  'DATABASE_URL',
] as const;

export const TEST_JWT_ISSUER = 'urn:ai-travel-planner:auth';
export const TEST_JWT_AUDIENCE = 'ai-travel-planner-api';

/**
 * Boots the application with the REAL token verifier and the REAL token
 * issuer, using a fresh RSA key pair that exists only for this test run.
 *
 * Unlike `createTestApp`, nothing about authentication is faked here.
 */
export async function createAuthTestApp(
  options: {
    /** Extra provider overrides, e.g. a fake model for the agent endpoint. */
    readonly overrides?: readonly {
      readonly token: unknown;
      readonly value: unknown;
    }[];
  } = {},
) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true,
  });

  const previous = Object.fromEntries(
    JWT_ENV_NAMES.map((name) => [name, process.env[name]]),
  );
  const previousObservability = Object.fromEntries(
    OBSERVABILITY_ENV_NAMES.map((name) => [name, process.env[name]]),
  );

  process.env.JWT_PUBLIC_KEY = await exportSPKI(publicKey);
  process.env.JWT_PRIVATE_KEY = await exportPKCS8(privateKey);
  process.env.JWT_ISSUER = TEST_JWT_ISSUER;
  process.env.JWT_AUDIENCE = TEST_JWT_AUDIENCE;
  delete process.env.JWT_ACCESS_TTL_SECONDS;
  // Pinned, not inherited: this harness reads and writes JSONL files, so a
  // `DATABASE_URL` in the developer's shell or in CI must not move it to
  // PostgreSQL. An explicit `file` also wins over a database outside
  // production, which is the documented rule in `observability/config.ts`.
  process.env.OBSERVABILITY_STORAGE = 'file';
  delete process.env.DATABASE_URL;

  // The HTTP tests need no database: users and groups live in memory. The
  // PostgreSQL repositories have their own integration tests. Plans are
  // in-memory here for the same reason: this harness boots the real modules
  // without a DATABASE_URL.
  const groupStore = new InMemoryGroupStore();
  const inviteStore = new InMemoryInviteStore();
  groupStore.invites = inviteStore;
  const users = new InMemoryUserRepository();
  // The protected-endpoint contract signs valid control tokens with subject
  // `user-1`. Posts now resolve roles from stored account data, so the harness
  // supplies that one test identity without changing the JWT test contract.
  const findByIds = users.findByIds.bind(users);
  users.findByIds = async (ids: string[]) => {
    const found = await findByIds(ids);

    if (!ids.includes('user-1') || found.some((user) => user.id === 'user-1')) {
      return found;
    }

    return [
      ...found,
      {
        id: 'user-1',
        email: 'user-1@example.com',
        displayName: 'Test user',
        passwordHash: 'test:hash',
        accountType: 'MEMBER' as const,
        adminRole: 'NONE' as const,
        createdAt: new Date(0),
      },
    ];
  };
  const clock = new TestClock();
  const store = new InMemoryStore();
  // The F4 durable ledger and idempotency repositories are PostgreSQL-backed
  // in production. This harness has no database, so the same interfaces are
  // served from memory; production composition is unchanged.
  const workflowStore = createCandidateWorkflowMemoryStore();
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(USER_REPOSITORY)
    .useValue(users)
    .overrideProvider(GROUP_STORE)
    .useValue(groupStore)
    .overrideProvider(INVITE_STORE)
    .useValue(inviteStore)
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(WEATHER_PROVIDER)
    .useValue(fixtureWeatherProvider())
    // In-memory plan persistence for this harness only. Production composes
    // the PostgreSQL repositories in `PlansModule`.
    .overrideProvider(InMemoryStore)
    .useValue(store)
    .overrideProvider(PLAN_REPOSITORY)
    .useValue(new InMemoryPlanRepository(store))
    .overrideProvider(PLAN_REVISION_REPOSITORY)
    .useValue(new InMemoryPlanRevisionRepository(store))
    .overrideProvider(PUBLICATION_REPOSITORY)
    .useValue(new InMemoryPublicationRepository(store))
    .overrideProvider(PLAN_EDITOR_REPOSITORY)
    .useValue(new InMemoryPlanEditorRepository(store))
    .overrideProvider(PRICED_ITEM_PROVIDER)
    .useValue(new InMemoryPricedItemProvider(store))
    // Profiles are persisted in PostgreSQL in production; this harness has no
    // database, so the same interface is served from memory.
    .overrideProvider(MEMBER_PROFILE_REPOSITORY)
    .useValue(new InMemoryMemberProfileRepository())
    // Run ownership is a PostgreSQL row in production; in memory here, so the
    // HTTP tests still need no database.
    .overrideProvider(PLANNING_RUN_REPOSITORY)
    .useValue(new InMemoryPlanningRunRepository())
    // Post persistence is PostgreSQL in production; in memory here so no
    // DATABASE_URL is needed for the real JWT + guard HTTP tests.
    .overrideProvider(POST_REPOSITORY)
    .useValue(new InMemoryPostRepository())
    .overrideProvider(BUDGET_PERSISTENCE_REPOSITORY)
    .useValue(new InMemoryBudgetPersistenceRepository(workflowStore))
    .overrideProvider(IDEMPOTENCY_REPOSITORY)
    .useValue(new InMemoryIdempotencyRepository(workflowStore));

  for (const override of options.overrides ?? []) {
    moduleFixture.overrideProvider(override.token).useValue(override.value);
  }

  const compiled = await moduleFixture.compile();

  const app = compiled.createNestApplication({ rawBody: true });

  configureApp(app);
  await app.init();

  async function close() {
    await app.close();

    for (const name of JWT_ENV_NAMES) {
      const value = previous[name];

      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }

    // Restored, so a spec cannot leak the pin into the next one.
    for (const name of OBSERVABILITY_ENV_NAMES) {
      const value = previousObservability[name];

      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }

  return {
    app,
    close,
    groupStore,
    inviteStore,
    clock,
    users,
    publicKey,
    privateKey,
    issuer: TEST_JWT_ISSUER,
    audience: TEST_JWT_AUDIENCE,
  };
}
