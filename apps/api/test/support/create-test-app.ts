import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';

import { AppModule } from '../../src/app.module.js';
import { ACCESS_TOKEN_VERIFIER } from '../../src/auth/access-token-verifier.js';
import { InvalidAccessTokenError } from '../../src/auth/invalid-access-token.error.js';
import { InMemoryUserRepository } from '../../src/auth/users/in-memory-user.repository.js';
import { USER_REPOSITORY } from '../../src/auth/users/user.repository.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { PLAN_RULE_SOURCES } from '../../src/plans/repositories/repository.tokens.js';
import type {
  PlanRuleSources,
  ProviderRuleSources,
} from '../../src/plans/domain/plan-validator.js';
import { PRICED_ITEM_PROVIDER } from '../../src/plans/domain/priced-item-provider.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryPlanRepository } from '../../src/plans/repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPlanRevisionRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPublicationRepository } from '../../src/plans/repositories/in-memory/in-memory-publication.repository.js';
import { InMemoryPlanEditorRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-editor.repository.js';
import { InMemoryPricedItemProvider } from '../../src/plans/repositories/in-memory/in-memory-priced-item.provider.js';
import { InMemoryPlanningRequestRepository } from '../../src/plans/repositories/in-memory/in-memory-planning-request.repository.js';
import {
  PLAN_EDITOR_REPOSITORY,
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PLANNING_REQUEST_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from '../../src/plans/repositories/repository.tokens.js';
import { createMemoryTelemetrySink } from '../../src/observability/sink.js';
import type { TelemetryEvent } from '../../src/observability/event.js';
import { TELEMETRY_SINK } from '../../src/observability/telemetry.module.js';
import { configureApp } from '../../src/configure-app.js';
import { CLOCK, type Clock } from '../../src/common/clock.js';
import { WEATHER_PROVIDER } from '../../src/weather/weather-provider.js';
import { TestClock } from './test-clock.js';
import { fixtureWeatherProvider } from './weather.js';
import type { CandidateShortlistRecord } from '../../src/candidate-workflow/persistence.types.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
  InMemoryIdempotencyRepository,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';

/**
 * Production has one CandidateShortlist table. In memory, the plan adapters
 * read shortlists by run id from their own store, so every shortlist write is
 * mirrored there.
 */
export class MirroredShortlists extends Map<string, CandidateShortlistRecord> {
  constructor(private readonly plans: InMemoryStore) {
    super();
  }

  override set(id: string, row: CandidateShortlistRecord): this {
    this.plans.candidateShortlists.set(row.runId, row);
    return super.set(id, row);
  }
}

/**
 * The telemetry events one test app recorded.
 *
 * The harness replaces the application's sink with an in-memory one, so a test
 * reads the exact events the running code emitted, in order, and no test writes
 * a telemetry file. Keyed by app, so a suite can hold several.
 */
const telemetryByApp = new WeakMap<INestApplication, TelemetryEvent[]>();

export function telemetryEventsOf(app: INestApplication): TelemetryEvent[] {
  return telemetryByApp.get(app) ?? [];
}

/**
 * The HTTP test application.
 *
 * The production API composes PostgreSQL-backed plan, revision, publication
 * and price providers. These tests use the in-memory implementations instead,
 * so they can seed exact data without a database; that substitution exists
 * only here, in the test harness, never in `PlansModule`.
 *
 * `ruleSources` replaces the M6 rule lookups (places, travel time, rain) when
 * a test needs controlled data; the real `DefaultPlanValidator` still runs.
 * `clock` decides the day a Save happens on, so which dates have a forecast.
 */
export async function createTestApp(
  options: {
    readonly ruleSources?: PlanRuleSources | ProviderRuleSources;
    readonly clock?: Clock;
  } = {},
) {
  // The one group store of the application, in memory for the HTTP tests.
  // Groups, drafts and Save all read it, so a group created through the API
  // is the group a plan is checked against.
  const groupStore = new InMemoryGroupStore();
  // The one in-memory store of these tests, shared by every plan adapter so
  // a draft written by one route is the draft Save reads.
  const store = new InMemoryStore();
  const candidates = {
    ...createCandidateWorkflowMemoryStore(),
    shortlists: new MirroredShortlists(store),
  };
  // One in-memory telemetry stream per test app: a test reads exactly the
  // events the running code emitted, and no test writes a log file.
  const memory = createMemoryTelemetrySink();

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
          'shared-editor-token': '770e8400-e29b-41d4-a716-446655440003',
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
    // Users are PostgreSQL rows in production; this harness has no database,
    // so the same repository interface is served from memory. Without this
    // override the real `PrismaUserRepository` is resolved and a route that
    // reads user names (draft sharing's editor list) fails on a missing
    // DATABASE_URL.
    .overrideProvider(USER_REPOSITORY)
    .useValue(new InMemoryUserRepository())
    // The store the suites seed through `app.get(InMemoryStore)` must be the
    // exact instance the in-memory adapters below read.
    .overrideProvider(InMemoryStore)
    .useValue(store)
    // In-memory plan persistence: this harness only, never production.
    .overrideProvider(PLAN_REPOSITORY)
    .useValue(new InMemoryPlanRepository(store))
    .overrideProvider(PLAN_REVISION_REPOSITORY)
    .useValue(new InMemoryPlanRevisionRepository(store))
    .overrideProvider(PUBLICATION_REPOSITORY)
    .useValue(new InMemoryPublicationRepository(store))
    .overrideProvider(PLAN_EDITOR_REPOSITORY)
    .useValue(new InMemoryPlanEditorRepository(store))
    // The request registry, in memory for these tests only: the application
    // reads it from PostgreSQL.
    .overrideProvider(PLANNING_REQUEST_REPOSITORY)
    .useValue(new InMemoryPlanningRequestRepository(store))
    .overrideProvider(CANDIDATE_SHORTLIST_REPOSITORY)
    .useValue(new InMemoryCandidateShortlistRepository(candidates))
    .overrideProvider(CANDIDATE_ITEM_REPOSITORY)
    .useValue(new InMemoryCandidateItemRepository(candidates))
    .overrideProvider(IDEMPOTENCY_REPOSITORY)
    .useValue(new InMemoryIdempotencyRepository(candidates))
    .overrideProvider(PRICED_ITEM_PROVIDER)
    .useValue(new InMemoryPricedItemProvider(store))
    .overrideProvider(CLOCK)
    .useValue(
      options.clock ?? new TestClock(new Date('2026-12-14T08:00:00+07:00')),
    )
    .overrideProvider(WEATHER_PROVIDER)
    .useValue(fixtureWeatherProvider())
    .overrideProvider(PLAN_RULE_SOURCES)
    .useValue(options.ruleSources ?? createDefaultRuleSources())
    // One in-memory telemetry stream per test app: a test reads exactly the
    // events the running code emitted, and no test writes a log file.
    .overrideProvider(TELEMETRY_SINK)
    .useValue(memory.sink)
    .compile();

  const app = moduleFixture.createNestApplication({
    rawBody: true,
  });

  configureApp(app);

  await app.init();

  // The sink's own array, so appends made after init are visible to a test.
  telemetryByApp.set(app, memory.events);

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
