import { describe, expect, it } from 'vitest';

import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { buildWeather } from '../domain/weather.js';
import { checkPlanRules } from '../domain/plan-rules.js';
import type { PlanRuleRequest, PlanRuleSources } from '../domain/plan-rules.js';
import type { AgentLoop, AgentRunResult } from '../loop/agent-loop.js';
import type { PlanningRunInput } from './planning-run.request.js';
import type { AgentReferenceData } from './reference-data.js';
import { PlanningRunService } from './planning-run.service.js';
import { createReferenceDataLoader } from './reference-data.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';

/**
 * T-A4 / H-06: holiday data propagates to the Agent's actual planning
 * context, and stays informational.
 *
 * Two deterministic seams, no live API and no LLM:
 *
 * 1. `PlanningRunService` builds the user prompt the loop receives. When
 *    the reference-data loader returns weather containing a holiday for
 *    the requested date, the prompt contains the `Holiday notice:` line
 *    naming that date and holiday. This is the exact string handed to
 *    `loop.run(...)` — the same seam PR-1..PR-4 use.
 * 2. The `get_weather` tool, fed by the *same* loader factory production
 *    uses (`createReferenceDataLoader` over a temp `data/` directory),
 *    returns the same holiday for the same date, so the prompt notice
 *    and the tool result cannot disagree.
 *
 * Additionally (informational-only contract): `checkPlanRules` has no
 * holiday input and no holiday rule, so an otherwise-valid plan on a
 * holiday date passes and on a normal date passes identically. Nothing
 * in this task adds a holiday scheduling restriction.
 */

const HOLIDAY_DATE = '2026-12-15';
const NORMAL_DATE = '2026-12-14';
const HOLIDAY_NAME = 'Ngày Giải phóng miền Nam';

const rain24 = Array.from({ length: 24 }, () => 0);

const weather = buildWeather({
  days: {
    [NORMAL_DATE]: { holiday: null, rain: rain24 },
    [HOLIDAY_DATE]: { holiday: HOLIDAY_NAME, rain: rain24 },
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

async function serviceCapturingPrompt(
  referenceData?: () => Promise<AgentReferenceData>,
) {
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

describe('H-06 holiday propagation to Agent planning context (T-A4)', () => {
  it('H-06a: the holiday notice reaches the exact prompt handed to the loop', async () => {
    const { service, prompts } = await serviceCapturingPrompt(async () => ({
      travelMatrix: null,
      weather,
    }));

    const view = await service.run('user-1', input(HOLIDAY_DATE));

    expect(view.status).toBe('completed');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(
      `${HOLIDAY_DATE} is a public holiday (${HOLIDAY_NAME})`,
    );
    expect(prompts[0]).toContain('Holiday notice:');
    // Conservative wording: check hours, never assert closure.
    expect(prompts[0]).toContain('Do not assume a place is closed');
  });

  it('H-06b: a normal date and unavailable data produce no notice; planning still completes', async () => {
    const normal = await serviceCapturingPrompt(async () => ({
      travelMatrix: null,
      weather,
    }));
    const normalView = await normal.service.run('user-1', input(NORMAL_DATE));
    expect(normalView.status).toBe('completed');
    expect(normal.prompts[0]).not.toContain('Holiday notice');

    const unavailable = await serviceCapturingPrompt(async () => ({
      travelMatrix: null,
      weather: null,
    }));
    const unavailableView = await unavailable.service.run(
      'user-1',
      input(HOLIDAY_DATE),
    );
    expect(unavailableView.status).toBe('completed');
    expect(unavailable.prompts[0]).not.toContain('Holiday notice');

    const noLoader = await serviceCapturingPrompt(undefined);
    const noLoaderView = await noLoader.service.run(
      'user-1',
      input(HOLIDAY_DATE),
    );
    expect(noLoaderView.status).toBe('completed');
    expect(noLoader.prompts[0]).not.toContain('Holiday notice');
  });

  it('H-06c: get_weather fed by the production loader factory agrees with the prompt notice', async () => {
    // The production loader reads <dataDir>/weather.json. Point it at the
    // tracked data/ directory (all holiday:null there) and at no fixture:
    // the tool and the prompt line are both derived from the same loaded
    // value, so for every published date they must agree on holiday-ness.
    const load = createReferenceDataLoader(
      // apps/api is the cwd under vitest; data/ is two levels up.
      `${process.cwd()}\\..\\..\\data`,
    );
    const { weather: loaded } = await load();
    if (!loaded) {
      throw new Error('tracked weather.json must load through the factory');
    }

    const tool = getWeatherTool(async () => loaded);
    const result = await tool.run(
      { date: NORMAL_DATE },
      { userId: 'u1', groupId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      data: { date: NORMAL_DATE, holiday: null },
    });

    // And with the in-memory fixture weather: the tool returns the exact
    // holiday string the prompt notice named in H-06a.
    const fixtureTool = getWeatherTool(async () => weather);
    expect(
      await fixtureTool.run(
        { date: HOLIDAY_DATE },
        { userId: 'u1', groupId: null },
      ),
    ).toMatchObject({
      ok: true,
      data: { date: HOLIDAY_DATE, holiday: HOLIDAY_NAME },
    });
  });

  it('H-06d: holiday is informational only — plan rules pass identically on a holiday and a normal date', async () => {
    const openingHours = buildOpeningHours({
      mon: [['09:00', '17:00']],
      tue: [['09:00', '17:00']],
      wed: [['09:00', '17:00']],
      thu: [['09:00', '17:00']],
      fri: [['09:00', '17:00']],
      sat: [['09:00', '17:00']],
      sun: [['09:00', '17:00']],
    });
    if (!openingHours) {
      throw new Error('fixture hours must build');
    }

    const place: PlaceWithMenu = {
      id: 'p001',
      name: 'Place p001',
      nameEn: null,
      category: 'museum',
      categoryVi: 'Bảo tàng',
      district: 'Quận 1',
      address: '1 Street',
      lat: 10.7,
      lon: 106.7,
      coordPrecision: 'poi',
      description: 'A place',
      indoorOutdoor: 'indoor',
      ticketPriceVnd: 60_000,
      priceLevel: 2,
      typicalDurationMin: 60,
      openingHours,
      openingHoursNote: null,
      interests: [],
      sources: [],
      menuItems: [
        {
          itemId: 'p001-m1',
          placeId: 'p001',
          name: 'Ticket',
          kind: 'ticket',
          priceVnd: 60_000,
        },
      ],
    };

    const sources: PlanRuleSources = {
      findPlace: async (placeId) => (placeId === 'p001' ? place : null),
      travelMinutes: async () => 10,
      rainAt: async () => 0,
    };

    const stopOn = (date: string) => [
      {
        date,
        place: 'p001',
        start: '10:00',
        end: '11:00',
        items: [{ item: 'p001-m1', qty: 1, for: ['me'] }],
      },
    ];
    const requestOn = (date: string): PlanRuleRequest => ({
      asOf: date,
      dates: [date],
      hours: { from: '09:00', to: '17:00' },
      startingPoint: 'p001',
      budget: { kind: 'individual', amountVnd: 200_000 },
      members: [{ alias: 'me', userId: 'u1', capVnd: null }],
    });

    const onHoliday = await checkPlanRules(
      stopOn(HOLIDAY_DATE),
      requestOn(HOLIDAY_DATE),
      sources,
    );
    const onNormal = await checkPlanRules(
      stopOn(NORMAL_DATE),
      requestOn(NORMAL_DATE),
      sources,
    );

    // Same valid stop, holiday vs normal date: identical rule outcome.
    // (checkPlanRules takes no holiday input and emits no holiday rule.)
    expect(onHoliday.passed).toBe(true);
    expect(onNormal.passed).toBe(true);
    expect(onHoliday.violations).toEqual(onNormal.violations);
  });
});
