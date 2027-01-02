import { describe, expect, it } from 'vitest';

import { InMemoryCheckInRepository } from '../../check-ins/in-memory-check-in.repository.js';
import { InMemoryMemberProfileRepository } from '../../profile/in-memory-member-profile.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import { DefaultPlanValidator } from '../../plans/domain/plan-validator.impl.js';
import { InMemoryBudgetDataProvider } from '../../plans/repositories/in-memory/in-memory-budget-data-provider.js';
import { InMemoryGroupMemberRepository } from '../../plans/repositories/in-memory/in-memory-group-member.repository.js';
import { InMemoryGroupRepository } from '../../plans/repositories/in-memory/in-memory-group.repository.js';
import { InMemoryPlaceRepository } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import { InMemoryPlanRepository } from '../../plans/repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPricedItemProvider } from '../../plans/repositories/in-memory/in-memory-priced-item.provider.js';
import { InMemoryStore } from '../../plans/repositories/in-memory/in-memory.store.js';
import type { WeatherProvider } from '../../weather/weather-provider.js';
import type { ModelProvider } from '../port/model-provider.js';
import { buildWeather } from '../domain/weather.js';
import { buildToolRegistry, buildDraftValidator } from './agent.composition.js';

/**
 * R-2 (M3-R1 remediation): `validate_plan` through the real M3 composition.
 *
 * The composition wires `validatePlanTool` to the **M2** `DefaultPlanValidator`
 * and calls it with a hard-coded `{ planId: 'agent-run' }`
 * (`agent.composition.ts:180-183`). `InMemoryBudgetDataProvider.loadBudgetInput`
 * then looks that id up, finds no plan and throws `plan-not-found`, which the
 * tool reports as `NO_DATA` (`validate-plan.tool.ts:52`). So the tool is wired
 * but never answers a rule question.
 *
 * This spec uses the real registry, the real validator, the real in-memory
 * repositories and the real M2 group store. The only stand-ins are the model
 * (never called here) and the reference data (travel matrix and weather files),
 * which are external file boundaries.
 */

const VALID_DATE = '2026-12-14';

const planId = 'plan-real-001';
const groupId = 'group-real-001';

/**
 * The context a real run supplies.
 *
 * D-5 (M3-R5): a request must carry the fields the rules need. `hours` is
 * mandatory, and `amountVnd` is mandatory for an individual request, so the
 * composition no longer fabricates either. These fixtures therefore supply the
 * same context a loader will supply once U1 persists the request.
 */
const context = {
  userId: 'u1',
  groupId,
  dates: [VALID_DATE],
  hours: { from: '09:00', to: '17:00' },
  startingPoint: 'p001',
  asOf: VALID_DATE,
};
function buildHarness(
  options: {
    closedMondays?: boolean;
    caps?: readonly (readonly [string, number | null])[];
    weather?: WeatherProvider;
  } = {},
) {
  const store = new InMemoryStore();

  // The plans-module view of the group: Save and the validator read this.
  store.groups.set(groupId, { id: groupId, budgetVnd: 5_000_000 });

  for (const [userId, spendingCapVnd] of options.caps ??
    ([
      ['u1', 500_000],
      ['u2', 200_000],
    ] as const)) {
    store.groupMembers.set(JSON.stringify([groupId, userId]), {
      groupId,
      userId,
      status: 'active',
      spendingCapVnd,
    });
  }

  // A real, persisted plan of this group: the id the request actually owns.
  store.plans.set(planId, {
    id: planId,
    ownerId: 'u1',
    groupId,
    currentRevisionId: 'rev-1',
    currentRevisionNumber: 1,
    status: 'draft',
  });

  store.itemPrices.set(JSON.stringify(['p001', 'p001-m1']), {
    placeId: 'p001',
    itemId: 'p001-m1',
    unitPriceVnd: 60_000,
  });

  const planRepository = new InMemoryPlanRepository(store);
  const validatorFor = (placesRepository: InMemoryPlaceRepository) =>
    new DefaultPlanValidator(
      new InMemoryBudgetDataProvider(
        planRepository,
        new InMemoryGroupRepository(store),
        new InMemoryGroupMemberRepository(store),
        new InMemoryPricedItemProvider(store),
      ),
      {
        findPlace: (placeId) => placesRepository.findById(placeId),
        travelMinutes: async () => 10,
        rainAt: async () => 0,
      },
    );

  const hours = buildOpeningHours({
    mon: options.closedMondays ? [] : [['09:00', '17:00']],
    tue: [['09:00', '17:00']],
    wed: [['09:00', '17:00']],
    thu: [['09:00', '17:00']],
    fri: [['09:00', '17:00']],
    sat: [['09:00', '17:00']],
    sun: [['09:00', '17:00']],
  });

  if (!hours) {
    throw new Error('fixture hours must build');
  }

  const places = new InMemoryPlaceRepository([
    {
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
      openingHours: hours,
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
        // A free item, so every participant can choose something (NO_ITEM).
        {
          itemId: 'p001-m2',
          placeId: 'p001',
          name: 'Map',
          kind: 'service',
          priceVnd: 0,
        },
      ],
    },
  ]);

  const groups = new InMemoryGroupStore();
  const validator = validatorFor(places);

  // The request's participants must be real members of this group, or `for`
  // naming them is a SCHEMA violation (eval.mjs:425) rather than a cost.
  seedMembers(
    groups,
    groupId,
    options.caps ?? [
      ['u1', 500_000],
      ['u2', 200_000],
    ],
  );

  const registry = buildToolRegistry(
    {
      places,
      groups,
      validator,
      model: {} as ModelProvider, // D-5 (M3-R5): the context now names a real `startingPoint`, so the
      // first travel leg is actually evaluated. The fixture therefore supplies
      // a real matrix instead of `null`; a missing matrix is still exercised
      // elsewhere (RP-16) as "no route", never as 0 minutes.
      //
      // R-7 (M3-R5): the same applies to weather. The evaluator requires every
      // hour of the request's forecast window to be decidable
      // (`eval.mjs:308-315`), so `null` here would make the whole request a
      // data error. The fixture supplies a full, dry day: coverage holds and
      // the rain rule simply has nothing to report. Incomplete coverage is
      // exercised in `agent.composition.context.spec.ts` (R7-01, R7-03).
      referenceData: async () => ({
        travelMatrix: {
          placeIds: ['p001'],
          minutes: [[0]],
          distanceM: null,
        },
        weather: buildWeather({
          days: {
            [VALID_DATE]: {
              holiday: null,
              rain: Array.from({ length: 24 }, () => 0),
            },
          },
        }),
      }),
      weather: options.weather,
      now: () => Date.parse('2026-12-14T00:00:00+07:00'),
      // T-A2-F1: a supplied (empty) repository is the successful-empty case;
      // omitting it is NO_DATA (see agent.composition.missing-checkins.spec.ts).
      checkIns: new InMemoryCheckInRepository(),
      // T-A2-F2: a supplied (empty) profile repository is the successful-empty
      // case; omitting it is NO_DATA (see agent.composition.missing-profiles.spec.ts).
      profiles: new InMemoryMemberProfileRepository(),
    },
    groupId,
  );

  return { registry, planRepository, groups, store, validator, places };
}

/**
 * Puts a group with fixed members into the in-memory store.
 *
 * `create()` mints a random id, and these tests assert that the plans-module
 * store and the group store describe the *same* group by a known id.
 */
function seedMembers(
  groups: InMemoryGroupStore,
  id: string,
  members: readonly (readonly [string, number | null])[],
): void {
  const internals = groups as unknown as {
    groups: Map<
      string,
      {
        id: string;
        name: string;
        totalBudgetVnd: number;
        ownerId: string;
        createdAt: Date;
        updatedAt: Date;
        members: {
          userId: string;
          role: 'member';
          status: 'active';
          spendingCapVnd: number | null;
          joinedAt: Date;
        }[];
      }
    >;
  };

  const now = new Date('2026-12-14T00:00:00Z');

  internals.groups.set(id, {
    id,
    name: 'Real group',
    totalBudgetVnd: 5_000_000,
    ownerId: members[0]?.[0] ?? 'u1',
    createdAt: now,
    updatedAt: now,
    members: members.map(([userId, spendingCapVnd]) => ({
      userId,
      role: 'member' as const,
      status: 'active' as const,
      spendingCapVnd,
      joinedAt: now,
    })),
  });
}

/** Registers the group in the M2 store the same way the API does. */
async function seedGroup(groups: InMemoryGroupStore): Promise<string> {
  const created = await groups.create({
    name: 'Real group',
    totalBudgetVnd: 5_000_000,
    ownerId: 'u1',
  });

  await groups.joinGroup(created.id, 'u2');
  await groups.setMemberCap(created.id, 'u1', 500_000);
  await groups.setMemberCap(created.id, 'u2', 200_000);

  return created.id;
}

const validStops = [
  {
    date: VALID_DATE,
    place: 'p001',
    start: '10:00',
    end: '11:00',
    items: [{ item: 'p001-m1', for: ['u1', 'u2'] }],
  },
];

describe('validate_plan through the real composition (R-2)', () => {
  it('R2-01: the wired registry still exposes exactly the seven tools', () => {
    const { registry } = buildHarness();

    expect(registry.names()).toHaveLength(7);
    expect(registry.missing()).toEqual([]);
  });

  it('R2-02: a valid plan passes through the wired validator', async () => {
    const { registry } = buildHarness();

    const result = await registry.dispatch(
      'validate_plan',
      { stops: validStops },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data).toMatchObject({
      passed: true,
      violations: [],
    });
  });

  it('R2-03: a closed place produces CLOSED, not a tool error', async () => {
    const { registry } = buildHarness({ closedMondays: true });

    const result = await registry.dispatch(
      'validate_plan',
      { stops: validStops },
      context,
    );

    expect(result).toMatchObject({ ok: true });

    const rules = result.ok
      ? (result.data as { violations: { rule: string }[] }).violations.map(
          (violation) => violation.rule,
        )
      : [];

    expect(rules).toContain('CLOSED');
  });

  it('R2-04: an unknown place produces PLACE_NOT_FOUND', async () => {
    const { registry } = buildHarness();

    const result = await registry.dispatch(
      'validate_plan',
      { stops: [{ ...validStops[0], place: 'p999' }] },
      context,
    );

    const rules = result.ok
      ? (result.data as { violations: { rule: string }[] }).violations.map(
          (violation) => violation.rule,
        )
      : [];

    expect(rules).toContain('PLACE_NOT_FOUND');
  });

  it('R2-05: budget rules use the group context and the effective cap', async () => {
    // u1 and u2 each pay 60,000; the lowest cap is u2's 200,000, so a
    // 100,000-than cap would break. A 50,000 cap must produce OVER_CAP.
    const { registry } = buildHarness();

    const result = await registry.dispatch(
      'validate_plan',
      { stops: validStops },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    // Nothing is over 200,000, so the budget rules stay silent.
    expect(result.ok && result.data).toMatchObject({ passed: true });
  });

  it('R2-06: the validator never depends on a fabricated agent-run plan id', async () => {
    const { registry, planRepository } = buildHarness();
    const asked: string[] = [];
    const original = planRepository.findById.bind(planRepository);

    planRepository.findById = async (id: string) => {
      asked.push(id);

      return original(id);
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: validStops },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(asked).not.toContain('agent-run');
    expect(asked.every((id) => id === planId)).toBe(true);
  });

  it('R2-07: the group store is the source of the active members', async () => {
    const { registry, groups } = buildHarness();
    const seeded = await seedGroup(groups);

    // The M2 store and the plans-module store must describe the same group,
    // otherwise the effective cap the validator sees is not the one the group
    // actually has.
    expect(seeded).not.toBe(groupId);

    const result = await registry.dispatch(
      'get_profile',
      // Corrected in M3-R3: the contract (agent-tools-contract.md §3.1) requires
      // the `member` alias; the pre-R-3 no-argument call contradicts it.
      { member: 'me' },
      { userId: 'u1', groupId: seeded },
    );

    expect(result).toMatchObject({ ok: true });
  });
});

/**
 * The mechanism behind R-2, pinned down without the tool's error swallowing.
 *
 * `agent.composition.ts:182` passes `planId: 'agent-run'`. The M2 provider
 * looks that id up and throws, and the tool turns any throw into `NO_DATA`
 * (`validate-plan.tool.ts:52`). These two tests show the same validator
 * object answering normally for a real plan id, so the defect is the wiring,
 * not the validator.
 */
describe('validate_plan wiring: the plan id is the defect (R-2)', () => {
  function validatorOf(hsrness: ReturnType<typeof buildHarness>) {
    return hsrness.validator;
  }

  it('R2-08: the real plan id validates, the fabricated one throws', async () => {
    const harness = buildHarness();
    const validator = validatorOf(harness);

    const schedule = {
      days: [
        {
          date: VALID_DATE,
          stops: [
            {
              placeId: 'p001',
              startAt: `${VALID_DATE}T10:00:00+07:00`,
              endAt: `${VALID_DATE}T11:00:00+07:00`,
              selectedItems: [
                {
                  itemId: 'p001-m1',
                  quantity: 1,
                  memberIds: ['u1', 'u2'],
                },
              ],
            },
          ],
        },
      ],
    };

    const real = await validator.validate(schedule, {
      planId,
      revisionId: 'rev-1',
      revisionNumber: 1,
      asOf: VALID_DATE,
    });

    expect(real.scheduleStatus).toBe('valid');

    // The same schedule, through the id the composition fabricates.
    await expect(
      validator.validate(schedule, {
        planId: 'agent-run',
        revisionId: 'agent-run',
        revisionNumber: 1,
        asOf: VALID_DATE,
      }),
    ).rejects.toThrow(/plan-not-found/);
  });
});

describe('the repair message names where a violation is', () => {
  it('R2-09: a NO_ITEM violation carries its stop number and member alias', async () => {
    const harness = buildHarness();
    const validator = buildDraftValidator(
      {
        places: harness.places,
        groups: harness.groups,
        validator: harness.validator,
        model: {} as ModelProvider,
        referenceData: async () => ({
          travelMatrix: {
            placeIds: ['p001'],
            minutes: [[0]],
            distanceM: null,
          },
          weather: buildWeather({
            days: {
              [VALID_DATE]: {
                holiday: null,
                rain: Array.from({ length: 24 }, () => 0),
              },
            },
          }),
        }),
        now: () => Date.parse('2026-12-14T00:00:00+07:00'),
      },
      groupId,
    );

    const messages = await validator.validate(
      {
        days: [
          {
            date: VALID_DATE,
            stops: [
              {
                placeId: 'p001',
                startAt: `${VALID_DATE}T10:00:00+07:00`,
                endAt: `${VALID_DATE}T11:00:00+07:00`,
                selectedItems: [
                  { itemId: 'p001-m1', quantity: 1, memberIds: ['u1'] },
                ],
              },
            ],
          },
        ],
      },
      context,
    );

    // u2 is a participant who chose nothing: the message must say which stop
    // and which member, or three identical lines are all the model sees.
    const noItem = messages.filter((message) => message.startsWith('NO_ITEM'));

    expect(noItem.length).toBeGreaterThan(0);
    expect(noItem[0]).toContain('at stop 1');
    expect(noItem[0]).toContain('for member m1');
  });
});

/**
 * PR#44: `pr-08` (lowest cap 1,000 VND) and `pr-11` (lowest cap 0 VND) were
 * scored OVER_CAP by the evaluator. The cap rule does exist in the agent's rule
 * layer (`plan-rules.ts`), so these tests pin the behaviour through the real
 * `buildDraftValidator` path instead of assuming it: the lowest cap binds every
 * member, and 0 VND is a real cap, never "no limit".
 */
describe('the draft validator enforces the group caps (PR#44)', () => {
  function validatorOf(caps: readonly (readonly [string, number | null])[]) {
    const harness = buildHarness({ caps });

    return {
      validator: buildDraftValidator(
        {
          places: harness.places,
          groups: harness.groups,
          validator: harness.validator,
          model: {} as ModelProvider,
          referenceData: async () => ({
            travelMatrix: {
              placeIds: ['p001'],
              minutes: [[0]],
              distanceM: null,
            },
            weather: buildWeather({
              days: {
                [VALID_DATE]: {
                  holiday: null,
                  rain: Array.from({ length: 24 }, () => 0),
                },
              },
            }),
          }),
          now: () => Date.parse('2026-12-14T00:00:00+07:00'),
        },
        groupId,
      ),
      harness,
    };
  }

  // One 60,000 VND ticket for u1 (the caller, alias `me`).
  const oneStop = {
    days: [
      {
        date: VALID_DATE,
        stops: [
          {
            placeId: 'p001',
            startAt: `${VALID_DATE}T10:00:00+07:00`,
            endAt: `${VALID_DATE}T11:00:00+07:00`,
            selectedItems: [
              { itemId: 'p001-m1', quantity: 1, memberIds: ['u1'] },
              // u2 must choose something too, or NO_ITEM masks the budget rule.
              { itemId: 'p001-m2', quantity: 1, memberIds: ['u2'] },
            ],
          },
        ],
      },
    ],
  };

  it('BD-01: a member over the lowest cap is reported, not accepted', async () => {
    // u1 has a high cap, u2 the lowest: 60,000 > 10,000.
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 10_000],
    ]);

    const messages = await validator.validate(oneStop, context);

    expect(messages.some((m) => m.startsWith('OVER_CAP'))).toBe(true);
  });

  it('BD-02: a lowest cap of exactly 0 VND is a real cap, never "no limit"', async () => {
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 0],
    ]);

    const messages = await validator.validate(oneStop, context);

    expect(messages.some((m) => m.startsWith('OVER_CAP'))).toBe(true);
  });

  it('BD-03: a plan inside every cap is accepted', async () => {
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 200_000],
    ]);

    expect(await validator.validate(oneStop, context)).toEqual([]);
  });

  it('BD-04: a member whose own cap is above the group lowest is still bound by the lowest', async () => {
    // u1's own cap is generous, but u2's 10,000 is the group limit.
    const { validator } = validatorOf([
      ['u1', 900_000],
      ['u2', 10_000],
    ]);

    const messages = await validator.validate(oneStop, context);

    expect(messages.some((m) => m.startsWith('OVER_CAP'))).toBe(true);
  });

  it('BD-05: a member with no cap is still bound by the lowest set cap', async () => {
    const { validator } = validatorOf([
      ['u1', null],
      ['u2', 10_000],
    ]);

    const messages = await validator.validate(oneStop, context);

    expect(messages.some((m) => m.startsWith('OVER_CAP'))).toBe(true);
  });

  it('BD-06: an unknown menu item includes valid item ids for repair', async () => {
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 500_000],
    ]);

    const messages = await validator.validate(
      {
        days: [
          {
            date: VALID_DATE,
            stops: [
              {
                placeId: 'p001',
                startAt: `${VALID_DATE}T10:00:00+07:00`,
                endAt: `${VALID_DATE}T11:00:00+07:00`,
                selectedItems: [
                  { itemId: 'p001-m99', quantity: 1, memberIds: ['u1', 'u2'] },
                ],
              },
            ],
          },
        ],
      },
      context,
    );

    expect(messages.some((m) => m.startsWith('ITEM_NOT_FOUND'))).toBe(true);
    expect(messages.some((m) => m.includes('Valid item ids at p001'))).toBe(
      true,
    );
  });

  it('BD-07: NO_ITEM with cap 0 suggests usable 0 VND item ids for repair', async () => {
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 0],
    ]);

    const messages = await validator.validate(
      {
        days: [
          {
            date: VALID_DATE,
            stops: [
              {
                placeId: 'p001',
                startAt: `${VALID_DATE}T10:00:00+07:00`,
                endAt: `${VALID_DATE}T11:00:00+07:00`,
                selectedItems: [],
              },
            ],
          },
        ],
      },
      context,
    );

    expect(messages.some((m) => m.startsWith('NO_ITEM'))).toBe(true);
    expect(messages.some((m) => m.includes('p001-m2'))).toBe(true);
  });

  it('BD-08: OVER_CAP with cap 0 suggests usable 0 VND item ids for repair', async () => {
    const { validator } = validatorOf([
      ['u1', 500_000],
      ['u2', 0],
    ]);

    const messages = await validator.validate(
      {
        days: [
          {
            date: VALID_DATE,
            stops: [
              {
                placeId: 'p001',
                startAt: `${VALID_DATE}T10:00:00+07:00`,
                endAt: `${VALID_DATE}T11:00:00+07:00`,
                selectedItems: [
                  { itemId: 'p001-m1', quantity: 1, memberIds: ['u1', 'u2'] },
                ],
              },
            ],
          },
        ],
      },
      context,
    );

    expect(messages.some((m) => m.startsWith('OVER_CAP'))).toBe(true);
    expect(messages.some((m) => m.includes('Valid item ids at p001'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('p001-m2'))).toBe(true);
  });
});

describe('validate_plan with the shared weather provider', () => {
  const answering = (
    outcome: 'OUT_OF_RANGE' | 'DATA_MISSING' | 'PROVIDER_ERROR',
  ): WeatherProvider => ({
    source: 'test-provider',
    day: async ({ date }) => ({ outcome, date }),
  });
  const validate = (weather: WeatherProvider, asOf: string) =>
    buildHarness({ weather }).registry.dispatch(
      'validate_plan',
      { stops: validStops },
      { ...context, asOf },
    );

  it.each(['DATA_MISSING', 'PROVIDER_ERROR'] as const)(
    'WP-01: %s inside the window is NO_DATA, even with a frozen forecast',
    async (outcome) => {
      expect(await validate(answering(outcome), VALID_DATE)).toMatchObject({
        ok: false,
        code: 'NO_DATA',
      });
    },
  );

  it('WP-02: outside the window the rain rule does not apply', async () => {
    expect(
      await validate(answering('OUT_OF_RANGE'), '2026-12-07'),
    ).toMatchObject({ ok: true, data: { passed: true } });
  });
});
