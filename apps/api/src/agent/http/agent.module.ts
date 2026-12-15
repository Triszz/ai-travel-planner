import { Module } from '@nestjs/common';
import { join } from 'node:path';

import { AuthModule } from '../../auth/auth.module.js';
import { GROUP_STORE } from '../../groups/group.store.js';
import { GroupsModule } from '../../groups/groups.module.js';
import { PlansModule } from '../../plans/plans.module.js';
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
import type { GeminiClientPort } from '../port/gemini-model-provider.js';
import type { ModelProvider } from '../port/model-provider.js';
import { createReferenceDataLoader } from './reference-data.js';
import { createFileRunLogSink } from './run-log.sink.js';
import { buildAgentLoop } from './agent.composition.js';
import { PlanningRunService } from './planning-run.service.js';
import { PlanningRunsController } from './planning-runs.controller.js';

export const AGENT_MODEL = Symbol('AGENT_MODEL');
export const AGENT_LOOP_FOR = Symbol('AGENT_LOOP_FOR');
export const GEMINI_CLIENT = Symbol('GEMINI_CLIENT');

/** The repository root, four levels above `apps/api/src/agent/http`. */
function defaultDataDir(): string {
  return process.env.DATA_DIR ?? join(process.cwd(), '..', '..', 'data');
}

@Module({
  imports: [AuthModule, GroupsModule, PlansModule, PlacesModule],
  controllers: [PlanningRunsController],
  providers: [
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
      useFactory: (clientFor: () => GeminiClientPort): ModelProvider =>
        new GeminiModelProvider({
          client: {
            // The SDK client is created once, then reused for every call.
            models: {
              generateContent: (params) =>
                clientFor().models.generateContent(params),
            },
          },
          model: process.env[GEMINI_MODEL_ENV] ?? DEFAULT_GEMINI_MODEL,
          apiKey: process.env[GEMINI_API_KEY_ENV],
        }),
      inject: [GEMINI_CLIENT],
    },
    {
      provide: AGENT_LOOP_FOR,
      useFactory: (
        places: PlaceRepository,
        groups: GroupStore,
        validator: PlanValidator,
        model: ModelProvider,
      ) => {
        const referenceData = createReferenceDataLoader(defaultDataDir());
        const runLogPath =
          process.env.AGENT_RUN_LOG_PATH ??
          join(process.cwd(), 'logs', 'agent-runs.jsonl');
        const onRunLogged = createFileRunLogSink(runLogPath);

        return (
          groupId: string | null,
          identity?: {
            readonly runId: string;
            readonly requestId: string;
            readonly userId: string;
            readonly groupId: string | null;
          },
        ) =>
          buildAgentLoop(
            {
              places,
              groups,
              validator,
              model,
              referenceData,
              now: () => Date.now(),
            },
            groupId,
            identity === undefined
              ? { onRunLogged }
              : { runLogIdentity: identity, onRunLogged },
          );
      },
      inject: [
        PLACE_REPOSITORY,
        GROUP_STORE,
        DefaultPlanValidator,
        AGENT_MODEL,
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
        ) => ReturnType<typeof buildAgentLoop>,
      ) => new PlanningRunService({ groups, loopFor }),
      inject: [GROUP_STORE, AGENT_LOOP_FOR],
    },
  ],
})
export class AgentModule {}
