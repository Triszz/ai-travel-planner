import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { InMemoryCheckInRepository } from '../../src/check-ins/in-memory-check-in.repository.js';
import { InMemoryMemberProfileRepository } from '../../src/profile/in-memory-member-profile.repository.js';
import { buildToolRegistry } from '../../src/agent/http/agent.composition.js';
import { buildWeather } from '../../src/agent/domain/weather.js';
import type { ModelProvider } from '../../src/agent/port/model-provider.js';
import type { PlanValidator } from '../../src/plans/domain/plan-validator.js';
import type { PlanStop } from '../../src/agent/domain/plan-stop.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import type { PlanTripContext } from '../../src/plans/domain/plan.js';

/**
 * T-A7: F4/F6 validator parity differential tests.
 *
 * The same plan (same places, same travel/rain sources, same group, caps and
 * total) is judged twice:
 *
 * - by the real Agent composition (`validate_plan` tool through
 *   `buildToolRegistry`, which runs the evaluator-mirroring
 *   `checkPlanRules` in `plan-rules.ts`), and
 * - by the real HTTP Save endpoint (`POST /api/v1/plans/:planId/save`, which
 *   runs `DefaultPlanValidator` = `checkScheduleRules` + `calculateBudget`).
 *
 * Only the data lookups are fixtures, and they are the *same* fixtures on
 * both sides. Neither side mocks the validator under test.
 *
 * The Agent identity is `owner-user` (alias `me`); the second active member
 * is `member-user` (alias `m1`). Save stops name those user ids, Agent stops
 * name the aliases, as each layer's contract requires.
 */

const DATE = '2026-12-14'; // a Monday
const OWNER = 'owner-user';
const MEMBER = 'member-user';

const ALIAS_TO_USER: Record<string, string> = {
  me: OWNER,
  m1: MEMBER,
};

interface Scenario {
  readonly stops: readonly PlanStop[];
  readonly places: readonly PlaceWithMenu[];
  readonly travelMinutes?: (from: string, to: string) => number | null;
  readonly rainAt?: (date: string, hour: number) => number | null;
  /** [userId, capVnd] pairs. Defaults: both members capped at 2,000,000. */
  readonly caps?: readonly (readonly [string, number | null])[];
  readonly groupTotalVnd?: number;
  readonly trip?: PlanTripContext;
}

interface ParityOutcome {
  readonly agentOk: boolean;
  readonly agentPassed: boolean | null;
  readonly agentRules: readonly string[];
  readonly agentCode: string | null;
  readonly saveStatus: number;
  readonly saveCodes: readonly string[];
  readonly saveTopCode: string | null;
  readonly publications: number;
}

function menu(priceVnd = 100_000) {
  return [
    {
      itemId: 'm1',
      placeId: 'p1',
      name: 'Ticket',
      kind: 'ticket' as const,
      priceVnd,
    },
  ];
}

function openPlace(id: string, overrides: Partial<PlaceWithMenu> = {}) {
  return testPlace(id, {
    menuItems: [
      {
        itemId: 'm1',
        placeId: id,
        name: 'Ticket',
        kind: 'ticket',
        priceVnd: 100_000,
      },
    ],
    ...overrides,
  });
}

/** The Save-side schedule of an Agent stop list, grouped by date. */
function toSchedule(stops: readonly PlanStop[]) {
  const byDate = new Map<string, unknown[]>();

  for (const stop of stops) {
    const entry = {
      placeId: stop.place,
      startAt: `${stop.date}T${stop.start}:00+07:00`,
      endAt: `${stop.date}T${stop.end}:00+07:00`,
      selectedItems: stop.items.map((item) => ({
        itemId: item.item,
        quantity: item.qty ?? 1,
        memberIds:
          item.for === null
            ? [OWNER, MEMBER]
            : item.for.map((alias) => ALIAS_TO_USER[alias] ?? alias),
      })),
    };

    const list = byDate.get(stop.date) ?? [];
    list.push(entry);
    byDate.set(stop.date, list);
  }

  return {
    days: [...byDate.entries()].map(([date, dayStops]) => ({
      date,
      stops: dayStops,
    })),
  };
}

const unusedValidator: PlanValidator = {
  validate: async () => {
    // The composition's validate_plan runs checkPlanRules directly; the
    // injected PlanValidator is never called by buildToolRegistry (traced in
    // T-A7). A call here would mean the wiring changed.
    throw new Error('validate_plan must not call the injected validator');
  },
};

async function runAgent(scenario: Scenario) {
  const caps =
    scenario.caps ??
    ([
      [OWNER, 2_000_000],
      [MEMBER, 2_000_000],
    ] as const);
  const groupId = 'parity-group';

  const groups = new InMemoryGroupStore();
  groups.seedGroup(groupId, {
    totalBudgetVnd: scenario.groupTotalVnd ?? 5_000_000,
    ownerId: OWNER,
  });

  for (const [userId, cap] of caps) {
    groups.seedMember(groupId, {
      userId,
      role: userId === OWNER ? 'owner' : 'member',
      spendingCapVnd: cap,
    });
  }

  const travel = scenario.travelMinutes ?? (() => 10);
  const rain = scenario.rainAt ?? (() => 0);
  const nodeIds = [
    ...new Set([
      scenario.trip?.startingPoint ?? 'p1',
      ...scenario.places.map((place) => place.id),
    ]),
  ];
  const dates = [...new Set(scenario.stops.map((stop) => stop.date))];

  const registry = buildToolRegistry(
    {
      places: new InMemoryPlaceRepository(scenario.places),
      groups,
      validator: unusedValidator,
      model: {} as ModelProvider,
      referenceData: async () => ({
        travelMatrix: {
          placeIds: nodeIds,
          minutes: nodeIds.map((from) => nodeIds.map((to) => travel(from, to))),
          distanceM: null,
        },
        weather: buildWeather({
          days: Object.fromEntries(
            dates.map((date) => [
              date,
              {
                holiday: null,
                rain: Array.from({ length: 24 }, (_, hour) => rain(date, hour)),
              },
            ]),
          ),
        }),
      }),
      now: () => Date.parse('2026-12-14T00:00:00+07:00'),
      profiles: new InMemoryMemberProfileRepository(),
      checkIns: new InMemoryCheckInRepository(),
    },
    groupId,
  );

  const result = await registry.dispatch(
    'validate_plan',
    { stops: scenario.stops },
    {
      userId: OWNER,
      groupId,
      dates,
      hours: { from: '08:00', to: '17:00' },
      startingPoint: scenario.trip?.startingPoint ?? 'p1',
      asOf: dates[0] ?? DATE,
    },
  );

  if (!result.ok) {
    return {
      agentOk: false,
      agentPassed: null,
      agentRules: [] as readonly string[],
      agentCode: result.code,
    };
  }

  const data = result.data as {
    passed: boolean;
    violations: { rule: string }[];
  };

  return {
    agentOk: true,
    agentPassed: data.passed,
    agentRules: data.violations.map((violation) => violation.rule),
    agentCode: null,
  };
}

describe('T-A7 validator parity: Agent validate_plan vs backend Save', () => {
  let app: INestApplication | undefined;
  let store: InMemoryStore;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function runSave(scenario: Scenario) {
    const caps =
      scenario.caps ??
      ([
        [OWNER, 2_000_000],
        [MEMBER, 2_000_000],
      ] as const);

    app = await createTestApp({
      ruleSources: {
        findPlace: async (placeId) =>
          scenario.places.find((place) => place.id === placeId) ?? null,
        travelMinutes: async (from, to) =>
          (scenario.travelMinutes ?? (() => 10))(from, to),
        rainAt: async (date, hour) =>
          (scenario.rainAt ?? (() => 0))(date, hour),
      },
    });
    store = app.get(InMemoryStore);
    const groups = app.get<InMemoryGroupStore>(GROUP_STORE);

    const planId = randomUUID();
    const groupId = randomUUID();
    const revision = {
      id: randomUUID(),
      planId,
      revisionNumber: 2,
      etag: `"revision-${randomUUID().slice(0, 8)}"`,
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
    };

    store.plans.set(planId, {
      id: planId,
      ownerId: OWNER,
      groupId,
      currentRevisionId: revision.id,
      currentRevisionNumber: revision.revisionNumber,
      status: 'draft',
      trip: scenario.trip ?? {
        date: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'p1',
      },
    });
    store.revisions.set(revision.id, {
      ...revision,
      content: toSchedule(scenario.stops) as never,
    });

    groups.seedGroup(groupId, {
      totalBudgetVnd: scenario.groupTotalVnd ?? 5_000_000,
      ownerId: OWNER,
    });

    for (const [userId, cap] of caps) {
      groups.seedMember(groupId, {
        userId,
        role: userId === OWNER ? 'owner' : 'member',
        spendingCapVnd: cap,
      });
    }

    for (const place of scenario.places) {
      for (const item of place.menuItems) {
        store.itemPrices.set(JSON.stringify([place.id, item.itemId]), {
          placeId: place.id,
          itemId: item.itemId,
          unitPriceVnd: item.priceVnd,
        });
      }
    }

    const response = await request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', `parity-${randomUUID()}`)
      .set('If-Match', revision.etag)
      .set('Content-Type', 'application/json');

    const violations = (response.body?.violations ?? []) as {
      code: string;
    }[];

    return {
      saveStatus: response.status,
      saveCodes: violations.map((violation) => violation.code),
      saveTopCode: (response.body?.code as string | undefined) ?? null,
      publications: store.publications.size,
    };
  }

  async function parity(scenario: Scenario): Promise<ParityOutcome> {
    const agent = await runAgent(scenario);
    const saved = await runSave(scenario);

    return { ...agent, ...saved };
  }

  const bothItem = { item: 'm1', qty: 1, for: ['me', 'm1'] } as const;

  const oneStop = (overrides: Partial<PlanStop> = {}): PlanStop => ({
    date: DATE,
    place: 'p1',
    start: '09:00',
    end: '10:00',
    items: [{ ...bothItem }],
    ...overrides,
  });

  it('PAR-01: the same valid plan is accepted by Agent validation and by Save', async () => {
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1')],
    });

    expect(outcome.agentOk).toBe(true);
    expect(outcome.agentPassed).toBe(true);
    expect(outcome.agentRules).toEqual([]);
    expect(outcome.saveStatus).toBe(201);
    expect(outcome.publications).toBe(1);
  });

  it('PAR-02: a closed venue (V2) is rejected by both paths, nothing published', async () => {
    const closedMonday = openPlace('p1', {
      openingHours: {
        mon: [{ startMinute: 13 * 60, endMinute: 17 * 60 }],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [],
      },
    });

    const outcome = await parity({
      stops: [oneStop()],
      places: [closedMonday],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('CLOSED');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('CLOSED');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-03: spending over the lowest member cap (V4) is rejected by both paths', async () => {
    // Each member pays the full 100,000; member-user's cap is 50,000, so the
    // lowest-cap rule binds everyone.
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1')],
      caps: [
        [OWNER, 2_000_000],
        [MEMBER, 50_000],
      ],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('OVER_CAP');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveTopCode).toBe('BUDGET_EXCEEDED');
    expect(outcome.saveCodes).toContain('BUDGET_EXCEEDED');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-04: exceeding the group total (V5 group budget) is rejected by both paths', async () => {
    // Group total is the sum of per-member charges: 100,000 x 2 = 200,000.
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1')],
      groupTotalVnd: 150_000,
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('OVER_TOTAL');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveTopCode).toBe('BUDGET_EXCEEDED');
    expect(outcome.saveCodes).toContain('GROUP_BUDGET_EXCEEDED');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-05a: an unknown place (V1) is rejected by both paths', async () => {
    const outcome = await parity({
      stops: [oneStop({ place: 'ghost' })],
      places: [openPlace('p1')],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('PLACE_NOT_FOUND');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('PLACE_NOT_FOUND');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-05b: an unknown menu item (V1) is rejected by both paths', async () => {
    const outcome = await parity({
      stops: [
        oneStop({
          items: [{ item: 'invented', qty: 1, for: ['me', 'm1'] }],
        }),
      ],
      places: [openPlace('p1')],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('ITEM_NOT_FOUND');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('ITEM_NOT_FOUND');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-06: an outdoor stop in rain above 60% is rejected by both paths', async () => {
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1', { indoorOutdoor: 'outdoor' })],
      rainAt: (_date, hour) => (hour === 9 ? 80 : 0),
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('RAIN');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('RAIN');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-07: a travel gap shorter than the motorbike time (V3) is rejected by both paths', async () => {
    const outcome = await parity({
      stops: [
        oneStop(),
        oneStop({ place: 'p2', start: '10:05', end: '11:00' }),
      ],
      places: [openPlace('p1'), openPlace('p2')],
      travelMinutes: () => 30,
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('TRAVEL_TIME');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('TRAVEL_TIME');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-08: the first travel leg from the starting point is judged the same way', async () => {
    // From 08:00 to a 09:00 first stop the gap is 60 min; the route needs 75.
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1')],
      travelMinutes: () => 75,
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('TRAVEL_TIME');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('TRAVEL_TIME');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-09: a place that is not a candidate (invalid ticket price) is rejected by both paths', async () => {
    const ineligible = openPlace('p1', { ticketPriceVnd: -1 });
    const outcome = await parity({
      stops: [oneStop()],
      places: [ineligible],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('PLACE_NOT_CANDIDATE');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('PLACE_NOT_CANDIDATE');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-10: a stop ending after the requested hours window is rejected by both paths', async () => {
    const outcome = await parity({
      stops: [oneStop({ start: '16:30', end: '17:30' })],
      places: [openPlace('p1')],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('OUTSIDE_REQUEST');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('OUTSIDE_REQUEST');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-11: undecidable rain fails closed on both paths (different codes, same refusal)', async () => {
    // Documented difference: the Agent answers NO_DATA (request-level rain
    // coverage gate), Save answers the WEATHER_DATA_MISSING violation. Both
    // refuse; neither reads missing rain as dry.
    const outcome = await parity({
      stops: [oneStop()],
      places: [openPlace('p1', { indoorOutdoor: 'outdoor' })],
      rainAt: () => null,
    });

    expect(outcome.agentOk).toBe(false);
    expect(outcome.agentCode).toBe('NO_DATA');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveCodes).toContain('WEATHER_DATA_MISSING');
    expect(outcome.publications).toBe(0);
  });

  it('PAR-12: a stop naming a non-member is refused by both paths and publishes nothing', async () => {
    // Documented mapping difference: the Agent answers SCHEMA (foreign alias),
    // Save names the rule as MEMBER_NOT_ACTIVE. Both refuse and neither
    // publishes.
    const outcome = await parity({
      stops: [
        oneStop({
          items: [{ item: 'm1', qty: 1, for: ['me', 'ghost-user'] }],
        }),
      ],
      places: [openPlace('p1')],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('SCHEMA');
    expect(outcome.saveStatus).toBe(422);
    expect(outcome.saveTopCode).toBe('PLAN_VALIDATION_FAILED');
    expect(outcome.saveCodes).toEqual(['MEMBER_NOT_ACTIVE']);
    expect(outcome.publications).toBe(0);
  });

  it('PAR-13: NO_ITEM is an evaluator/Agent rule that the Save contract does not enforce today', async () => {
    // Documented scope difference, pinned honestly (not a parity fix):
    // - Agent/evaluator: every member must choose an item at every candidate
    //   stop (NO_ITEM, DECISIONS 2026-12-12, evaluator gate).
    // - Save M6 scope (schedule-rules.ts header + manual-mode MM-E2E-01,
    //   whose valid manual schedule contains an empty-items stop that
    //   publishes): V1 existence, V2 hours, V3 travel, V4 caps/budget,
    //   rain. NO_ITEM is absent, so Save publishes this plan.
    // Agent-produced drafts cannot reach Save like this (the draft validator
    // blocks them); a hand-built manual draft can. Closing this gap is a
    // product-contract decision, recorded in the T-A7 AI-LOG entry.
    const outcome = await parity({
      stops: [oneStop({ items: [] })],
      places: [openPlace('p1')],
    });

    expect(outcome.agentPassed).toBe(false);
    expect(outcome.agentRules).toContain('NO_ITEM');
    expect(outcome.saveStatus).toBe(201);
    expect(outcome.publications).toBe(1);
  });
});

describe('T-A7 parity: edited and manual plans are revalidated at Save', () => {
  let app: INestApplication;
  let store: InMemoryStore;

  const groupId = '660e8400-e29b-41d4-a716-446655440000';
  const DATE = '2026-12-14';

  const scheduleFor = (startAt: string, endAt: string) => ({
    days: [
      {
        date: DATE,
        stops: [
          {
            placeId: 'p1',
            startAt: `${DATE}T${startAt}+07:00`,
            endAt: `${DATE}T${endAt}+07:00`,
            selectedItems: [
              { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
            ],
          },
        ],
      },
    ],
  });

  beforeEach(async () => {
    app = await createTestApp({
      ruleSources: createTestRuleSources({
        places: [
          testPlace('p1', {
            openingHours: {
              mon: [{ startMinute: 13 * 60, endMinute: 17 * 60 }],
              tue: [],
              wed: [],
              thu: [],
              fri: [],
              sat: [],
              sun: [],
            },
            menuItems: menu(),
          }),
        ],
        travelMinutes: () => 10,
        rainAt: () => 0,
      }),
    });
    store = app.get(InMemoryStore);
    const groups = app.get<InMemoryGroupStore>(GROUP_STORE);

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: 2_000_000,
    });
    store.itemPrices.set(JSON.stringify(['p1', 'm1']), {
      placeId: 'p1',
      itemId: 'm1',
      unitPriceVnd: 100_000,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('PAR-14: a hand-edited (manual-mode) revision is revalidated at Save and mutates nothing on rejection', async () => {
    // Manual mode has no endpoint of its own: POST creates the draft, PATCH
    // is the edit/confirmation step, Save revalidates the edited revision.
    const created = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule: scheduleFor('09:00:00', '10:00:00'),
        groupId,
        tripDate: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'p1',
      });

    expect(created.status).toBe(201);

    // The edit moves the stop to 14:00-15:00, inside opening hours, so the
    // *edited* revision is the valid one and must be what Save judges.
    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/plans/${created.body.planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', created.body.etag)
      .send({ schedule: scheduleFor('14:00:00', '15:00:00') });

    expect(edited.status).toBe(200);

    const saved = await request(app.getHttpServer())
      .post(`/api/v1/plans/${created.body.planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', 'parity-manual-edited-valid')
      .set('If-Match', edited.body.etag)
      .set('Content-Type', 'application/json');

    expect(saved.status).toBe(201);
    expect(saved.body.validator.validatedRevision).toBe(edited.body.revision);
    expect(store.publications.size).toBe(1);
  });

  it('PAR-15: a manual edit into a closed hour is rejected at Save with no revision or publication mutation', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule: scheduleFor('14:00:00', '15:00:00'),
        groupId,
        tripDate: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'p1',
      });

    expect(created.status).toBe(201);

    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/plans/${created.body.planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', created.body.etag)
      .send({ schedule: scheduleFor('09:00:00', '10:00:00') });

    expect(edited.status).toBe(200);

    const revisionCountBefore = store.revisions.size;
    const planBefore = { ...store.plans.get(created.body.planId)! };

    const saved = await request(app.getHttpServer())
      .post(`/api/v1/plans/${created.body.planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', 'parity-manual-edited-closed')
      .set('If-Match', edited.body.etag)
      .set('Content-Type', 'application/json');

    expect(saved.status).toBe(422);
    expect(saved.body.code).toBe('PLAN_VALIDATION_FAILED');
    expect(saved.body.violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'CLOSED' })]),
    );
    expect(store.publications.size).toBe(0);
    expect(store.revisions.size).toBe(revisionCountBefore);
    expect(store.plans.get(created.body.planId)).toMatchObject({
      currentRevisionId: planBefore.currentRevisionId,
      currentRevisionNumber: planBefore.currentRevisionNumber,
    });
  });
});
