import { randomUUID } from 'node:crypto';

import { Module } from '@nestjs/common';
import { join } from 'node:path';

import { AuthModule } from '../../auth/auth.module.js';
import {
  CHECK_IN_REPOSITORY,
  type CheckInRepository,
} from '../../check-ins/check-in.repository.js';
import { CheckInsModule } from '../../check-ins/check-ins.module.js';
import { DatabaseModule } from '../../database/database.module.js';
import { PrismaClientProvider } from '../../places/repositories/prisma-client.js';
import { GROUP_STORE } from '../../groups/group.store.js';
import { GroupsModule } from '../../groups/groups.module.js';
import { PlansModule } from '../../plans/plans.module.js';
import { PlanningRunsModule } from '../../planning-runs/planning-runs.module.js';
import { PLANNING_RUN_REPOSITORY } from '../../planning-runs/planning-run.repository.js';
import type { PlanningRunRepository } from '../../planning-runs/planning-run.repository.js';
import { ProfileModule } from '../../profile/profile.module.js';
import {
  MEMBER_PROFILE_REPOSITORY,
  type MemberProfileRepository,
} from '../../profile/member-profile.repository.js';
import { PLACE_REPOSITORY } from '../../places/repositories/repository.tokens.js';
import { PlacesModule } from '../../places/places.module.js';
import { DefaultPlanValidator } from '../../plans/domain/plan-validator.impl.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { PlaceRepository } from '../../places/repositories/place.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import {
  createGeminiClient,
  DEFAULT_GEMINI_MODEL,
  GEMINI_API_KEY_ENV,
  GEMINI_MODEL_ENV,
  GeminiModelProvider,
  MissingGeminiApiKeyError,
} from '../port/gemini-model-provider.js';
import {
  DeepSeekModelProvider,
  deepseekConfigFromEnv,
} from '../port/deepseek-model-provider.js';
import type { GeminiClientPort } from '../port/gemini-model-provider.js';
import type { ModelProvider } from '../port/model-provider.js';
import { createReferenceDataLoader } from './reference-data.js';
import { defaultReferenceDataDir } from './reference-data-path.js';
import type { AgentReferenceData } from './reference-data.js';
import { createFileRunLogSink } from './run-log.sink.js';
import type { TelemetrySink } from '../../observability/sink.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import {
  TELEMETRY_SINK,
  TelemetryModule,
} from '../../observability/telemetry.module.js';
import { buildAgentLoop } from './agent.composition.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import { PlanningRunService } from './planning-run.service.js';
import { PlanningRunsController } from './planning-runs.controller.js';
import { IDEMPOTENCY_REPOSITORY } from '../../candidate-workflow/repositories/repository.tokens.js';
import type { IdempotencyRepository } from '../../candidate-workflow/repositories/idempotency.port.js';
import { BUDGET_PERSISTENCE_REPOSITORY } from '../../candidate-workflow/repositories/repository.tokens.js';
import type { BudgetPersistenceRepository } from '../../candidate-workflow/repositories/budget-ledger.port.js';
import { CandidateWorkflowModule } from '../../candidate-workflow/candidate-workflow.module.js';
import { CLOCK, type Clock } from '../../common/clock.js';
import {
  WEATHER_PROVIDER,
  type WeatherProvider,
} from '../../weather/weather-provider.js';
import { WeatherModule } from '../../weather/weather.module.js';

export const AGENT_MODEL = Symbol('AGENT_MODEL');
export const AGENT_LOOP_FOR = Symbol('AGENT_LOOP_FOR');
export const GEMINI_CLIENT = Symbol('GEMINI_CLIENT');
/**
 * The one server-owned worker identity source for durable execution attempts.
 *
 * A fresh id is minted for every stage attempt, never accepted from a request.
 */
export const AGENT_WORKER_ID = Symbol('AGENT_WORKER_ID');
/**
 * The one reference-data loader of the process.
 *
 * It serves the travel matrix and the holiday notice. Live rain comes from
 * `WEATHER_PROVIDER`, never from the frozen `weather.json`.
 */
export const AGENT_REFERENCE_DATA = Symbol('AGENT_REFERENCE_DATA');

@Module({
  imports: [
    AuthModule,
    DatabaseModule,
    GroupsModule,
    PlansModule,
    PlacesModule,
    ProfileModule,
    CheckInsModule,
    PlanningRunsModule,
    TelemetryModule,
    CandidateWorkflowModule,
    WeatherModule,
  ],
  controllers: [PlanningRunsController],
  providers: [
    {
      // Read once per process: the frozen reference files never change while
      // the process runs, and every consumer must see the same data.
      provide: AGENT_REFERENCE_DATA,
      useFactory: (): (() => Promise<AgentReferenceData>) =>
        createReferenceDataLoader(defaultReferenceDataDir()),
    },
    {
      // Built on first use, not at import time: a missing key must not stop
      // unrelated routes from starting.
      provide: GEMINI_CLIENT,
      useFactory: (): (() => GeminiClientPort) => {
        let client: GeminiClientPort | undefined;

        return () => {
          if (client) {
            return client;
          }

          const apiKey = process.env[GEMINI_API_KEY_ENV];

          if (!apiKey) {
            throw new MissingGeminiApiKeyError();
          }

          client = createGeminiClient(apiKey);

          return client;
        };
      },
    },
    {
      provide: AGENT_MODEL,
      useFactory: (clientFor: () => GeminiClientPort): ModelProvider => {
        const selectedProvider =
          process.env.MODEL_PROVIDER?.trim().toLowerCase() || 'gemini';

        if (selectedProvider === 'deepseek') {
          return new DeepSeekModelProvider(deepseekConfigFromEnv());
        }

        if (selectedProvider !== 'gemini') {
          throw new Error(
            `Unsupported MODEL_PROVIDER value: ${JSON.stringify(selectedProvider)}. Supported values: gemini, deepseek.`,
          );
        }

        return new GeminiModelProvider({
          client: {
            // The SDK client is created once, then reused for every call.
            models: {
              generateContent: (params) =>
                clientFor().models.generateContent(params),
            },
          },
          // Trimmed, like `geminiConfigFromEnv`: an empty template value
          // (`GEMINI_MODEL=`) must fall back to the priced default, or the
          // model id is `gemini:` and the spend ledger refuses every call.
          model: process.env[GEMINI_MODEL_ENV]?.trim() || DEFAULT_GEMINI_MODEL,
          apiKey: process.env[GEMINI_API_KEY_ENV],
        });
      },
      inject: [GEMINI_CLIENT],
    },
    {
      provide: AGENT_WORKER_ID,
      useFactory: (): (() => string) => randomUUID,
    },
    {
      provide: AGENT_LOOP_FOR,
      useFactory: (
        places: PlaceRepository,
        groups: GroupStore,
        validator: PlanValidator,
        model: ModelProvider,
        telemetrySink: TelemetrySink,
        profiles: MemberProfileRepository,
        checkIns: CheckInRepository,
        referenceData: () => Promise<AgentReferenceData>,
        budgetRepository: BudgetPersistenceRepository,
        nextWorkerId: () => string,
        weather: WeatherProvider,
      ) => {
        const runLogPath =
          process.env.AGENT_RUN_LOG_PATH ??
          join(process.cwd(), 'logs', 'agent-runs.jsonl');
        const onRunLogged = createFileRunLogSink(runLogPath);
        // Telemetry is the application's one structured stream (see
        // `TelemetryModule`): the agent writes its spans to it, and the plan
        // lifecycle writes its request events to the same one, so a reader can
        // pair them.

        return (
          groupId: string | null,
          identity?: {
            readonly runId: string;
            readonly requestId: string;
            readonly userId: string;
            readonly groupId: string | null;
          },
          execution?: {
            readonly stage: 'COLLECTION' | 'SCHEDULE';
            readonly attempt: number;
            readonly workerId?: string;
            readonly collection?: boolean;
            readonly activeAliases?: readonly string[];
          },
        ) =>
          buildAgentLoop(
            {
              places,
              groups,
              validator,
              model,
              referenceData,
              weather,
              now: () => Date.now(),
              profiles,
              checkIns,
            },
            groupId,
            {
              ...(identity === undefined ? {} : { runLogIdentity: identity }),
              onRunLogged,
              telemetry: createTelemetryRecorder({ sink: telemetrySink }),
              production: { budgetRepository, nextWorkerId, execution },
            },
          );
      },
      inject: [
        PLACE_REPOSITORY,
        GROUP_STORE,
        DefaultPlanValidator,
        AGENT_MODEL,
        TELEMETRY_SINK,
        MEMBER_PROFILE_REPOSITORY,
        CHECK_IN_REPOSITORY,
        AGENT_REFERENCE_DATA,
        BUDGET_PERSISTENCE_REPOSITORY,
        AGENT_WORKER_ID,
        WEATHER_PROVIDER,
      ],
    },
    {
      provide: PlanningRunService,
      useFactory: (
        groups: GroupStore,
        loopFor: (
          groupId: string | null,
          identity?: {
            readonly runId: string;
            readonly requestId: string;
            readonly userId: string;
            readonly groupId: string | null;
          },
          execution?: {
            readonly stage: 'COLLECTION' | 'SCHEDULE';
            readonly attempt: number;
            readonly workerId?: string;
            readonly collection?: boolean;
            readonly activeAliases?: readonly string[];
          },
        ) => AgentLoop | Promise<AgentLoop>,
        runs: PlanningRunRepository,
        referenceData: () => Promise<AgentReferenceData>,
        budgetRepository: BudgetPersistenceRepository,
        idempotency: IdempotencyRepository,
        nextWorkerId: () => string,
        telemetrySink: TelemetrySink,
        prismaProvider: PrismaClientProvider,
        clock: Clock,
      ) =>
        new PlanningRunService({
          groups,
          loopFor,
          runs,
          referenceData,
          budgetRepository,
          idempotency,
          nextWorkerId,
          clock,
          telemetry: createTelemetryRecorder({ sink: telemetrySink }),
          // Single shared Prisma transaction client for B3a claim, PlanningRun
          // creation, guarded bind and locked recovery reads.
          runTransaction: (work) =>
            prismaProvider.getClient().$transaction((tx) => work(tx)),
        }),
      inject: [
        GROUP_STORE,
        AGENT_LOOP_FOR,
        PLANNING_RUN_REPOSITORY,
        AGENT_REFERENCE_DATA,
        BUDGET_PERSISTENCE_REPOSITORY,
        IDEMPOTENCY_REPOSITORY,
        AGENT_WORKER_ID,
        TELEMETRY_SINK,
        PrismaClientProvider,
        CLOCK,
      ],
    },
  ],
  // Consumed by the F5 candidate workflow: Stage 1 reuses the collection run,
  // and Stage 2 opens a SCHEDULE attempt on the same durable budget.
  exports: [PlanningRunService, AGENT_LOOP_FOR, AGENT_REFERENCE_DATA],
})
export class AgentModule {}
