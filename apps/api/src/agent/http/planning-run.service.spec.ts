import { describe, expect, it } from 'vitest';

import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import { buildWeather } from '../domain/weather.js';
import type { AgentLoop, AgentRunResult } from '../loop/agent-loop.js';
import type { PlanningRunInput } from './planning-run.request.js';
import type { AgentReferenceData } from './reference-data.js';
import { PlanningRunService } from './planning-run.service.js';

/**
 * PR-1..PR-4: the holiday notice reaches the prompt the planner actually
 * receives, and a request without holiday data is planned exactly as before.
 */

const HOLIDAY_DATE = '2026-12-15';

const weather = buildWeather({
  days: {
    '2026-12-14': { holiday: null, rain: Array<number | null>(24).fill(0) },
    '2026-12-15': {
      holiday: 'Tết Dương lịch',
      rain: Array<number | null>(24).fill(0),
    },
  },
})!;

const done: AgentRunResult = {
  status: 'completed',
  draft: { days: [] },
  warnings: [],
  limitReached: null,
  toolCalls: [],
  repairRounds: 0,
  usage: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costMicros: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
  },
};

function input(date: string): PlanningRunInput {
  return {
    prompt: 'A museum day',
    date,
    groupId: null,
    hoursFrom: '09:00',
    hoursTo: '17:00',
    startingPoint: 'p001',
    amountVnd: 200_000,
  };
}

/** A service whose loop records the prompt instead of calling a model. */
async function serviceWith(
  referenceData?: () => Promise<AgentReferenceData>,
): Promise<{ service: PlanningRunService; prompts: string[] }> {
  const prompts: string[] = [];
  const loop = {
    run: async (userRequest: string) => {
      prompts.push(userRequest);

      return done;
    },
  } as unknown as AgentLoop;

  const service = new PlanningRunService({
    groups: new InMemoryGroupStore(),
    loopFor: () => loop,
    runs: new InMemoryPlanningRunRepository(),
    ...(referenceData === undefined ? {} : { referenceData }),
  });

  return { service, prompts };
}

const withWeather = async (): Promise<AgentReferenceData> => ({
  travelMatrix: null,
  weather,
});

describe('PlanningRunService holiday context', () => {
  it('PR-1: a known holiday is passed into the planning prompt', async () => {
    const { service, prompts } = await serviceWith(withWeather);

    await service.run('user-1', input(HOLIDAY_DATE));

    expect(prompts[0]).toContain('Holiday notice');
    expect(prompts[0]).toContain('Tết Dương lịch');
  });

  it('PR-2: an ordinary day gets no holiday notice', async () => {
    const { service, prompts } = await serviceWith(withWeather);

    await service.run('user-1', input('2026-12-14'));

    expect(prompts[0]).not.toContain('Holiday notice');
  });

  it('PR-3: a null holiday does not break normal planning', async () => {
    const { service, prompts } = await serviceWith(async () => ({
      travelMatrix: null,
      weather: null,
    }));

    const view = await service.run('user-1', input(HOLIDAY_DATE));

    expect(view.status).toBe('completed');
    expect(prompts[0]).toContain('Plan 2026-12-15: A museum day');
    expect(prompts[0]).not.toContain('Holiday notice');
  });

  it('PR-4: a failing reference-data loader never fails the run', async () => {
    const { service, prompts } = await serviceWith(async () => {
      throw new Error('data directory is unreadable');
    });

    const view = await service.run('user-1', input(HOLIDAY_DATE));

    expect(view.status).toBe('completed');
    expect(prompts[0]).not.toContain('Holiday notice');
  });
});
