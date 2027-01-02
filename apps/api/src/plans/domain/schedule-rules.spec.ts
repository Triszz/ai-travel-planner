import { describe, expect, it } from 'vitest';

import { buildTestOpeningHours } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import type { PlanRuleSources } from './plan-validator.js';
import type { Schedule } from './schedule.js';
import { checkScheduleRules } from './schedule-rules.js';
import type { TripContext } from './schedule-rules.js';

/**
 * The five M6 rules, one describe block per rule.
 *
 * Every case is deterministic: the place, the route and the rain come from the
 * fixtures below, never from the network, a live model or the real dataset.
 * The expected answers are the evaluator's own semantics
 * (`travel-eval/eval.mjs`), quoted next to the case that depends on them.
 */

const DATE = '2026-12-14'; // a Monday
const ASOF = '2026-12-14';

const ALL_DAY = buildTestOpeningHours({
  mon: [{ startMinute: 0, endMinute: 1440 }],
  tue: [{ startMinute: 0, endMinute: 1440 }],
  wed: [{ startMinute: 0, endMinute: 1440 }],
  thu: [{ startMinute: 0, endMinute: 1440 }],
  fri: [{ startMinute: 0, endMinute: 1440 }],
  sat: [{ startMinute: 0, endMinute: 1440 }],
  sun: [{ startMinute: 0, endMinute: 1440 }],
});

function place(overrides: Partial<PlaceWithMenu> = {}): PlaceWithMenu {
  return {
    id: 'p1',
    name: 'Test place',
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: 'Address',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 0,
    priceLevel: 1,
    typicalDurationMin: 60,
    openingHours: buildTestOpeningHours({
      mon: [
        { startMinute: 8 * 60, endMinute: 12 * 60 },
        { startMinute: 13 * 60, endMinute: 17 * 60 },
      ],
    }),
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [
      {
        itemId: 'm1',
        placeId: 'p1',
        name: 'Ticket',
        kind: 'ticket',
        priceVnd: 50_000,
      },
    ],
    ...overrides,
  };
}

function sources(overrides: Partial<PlanRuleSources> = {}): PlanRuleSources {
  const places = new Map<string, PlaceWithMenu>([
    ['p1', place()],
    ['p2', place({ id: 'p2', indoorOutdoor: 'outdoor' })],
  ]);

  return {
    findPlace: async (id) => places.get(id) ?? null,
    travelMinutes: async () => 20,
    rainAt: async () => 0,
    ...overrides,
  };
}

function schedule(
  stops: {
    placeId: string;
    start: string;
    end: string;
    /** The calendar date of the stop, when it is not the schedule date. */
    date?: string;
    items?: { itemId: string; quantity: number; memberIds: string[] }[];
  }[],
  date = DATE,
): Schedule {
  return {
    days: [
      {
        date,
        stops: stops.map((stop) => ({
          placeId: stop.placeId,
          startAt: `${stop.date ?? date}T${stop.start}:00+07:00`,
          endAt: `${stop.date ?? date}T${stop.end}:00+07:00`,
          selectedItems: stop.items ?? [
            { itemId: 'm1', quantity: 1, memberIds: ['u1'] },
          ],
        })),
      },
    ],
  };
}

/**
 * A stop that starts on `date` and ends on the following day, for the
 * overnight cases. The schedule groups both stops under `date`, which is what
 * a plan saved for one day looks like when the last stop runs past midnight.
 */
function overnightSchedule(
  startTime: string,
  endNextDay: string,
  date = DATE,
  nextDate = '2026-12-15',
): Schedule {
  return {
    days: [
      {
        date,
        stops: [
          {
            placeId: 'p1',
            startAt: `${date}T${startTime}:00+07:00`,
            endAt: `${nextDate}T${endNextDay}:00+07:00`,
            selectedItems: [{ itemId: 'm1', quantity: 1, memberIds: ['u1'] }],
          },
        ],
      },
    ],
  };
}

const run = (
  s: Schedule,
  src: PlanRuleSources = sources(),
  asOf = ASOF,
  trip?: TripContext,
) => checkScheduleRules(s, src, asOf, trip);

const codes = async (
  s: Schedule,
  src: PlanRuleSources = sources(),
  asOf = ASOF,
  trip?: TripContext,
) => (await run(s, src, asOf, trip)).map((violation) => violation.code);

// ---------------------------------------------------------------------------
// V1 - place and item existence
// ---------------------------------------------------------------------------

describe('V1 place and item existence', () => {
  it('V1-N1: rejects an unknown place', async () => {
    const found = await run(
      schedule([{ placeId: 'ghost', start: '09:00', end: '10:00' }]),
    );

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'PLACE_NOT_FOUND',
        path: 'days[0].stops[0]',
      }),
    );
  });

  it('V1-N2: rejects an unknown menu item at a real place', async () => {
    const found = await run(
      schedule([
        {
          placeId: 'p1',
          start: '09:00',
          end: '10:00',
          items: [{ itemId: 'invented', quantity: 1, memberIds: ['u1'] }],
        },
      ]),
    );

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'ITEM_NOT_FOUND',
        path: 'days[0].stops[0].selectedItems',
      }),
    );
  });

  it('V1-N3: an item of another place is rejected', async () => {
    // eval.mjs:494-497: a menu item that belongs to another place is not found.
    const found = await run(
      schedule([
        {
          placeId: 'p2',
          start: '09:00',
          end: '10:00',
          items: [{ itemId: 'm1', quantity: 1, memberIds: ['u1'] }],
        },
      ]),
      sources({
        findPlace: async (id) =>
          id === 'p2' ? place({ id: 'p2', menuItems: [] }) : place(),
      }),
    );

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'ITEM_NOT_FOUND' }),
    );
  });

  it('V1-P1: passes a real place with a real item', async () => {
    expect(
      await codes(schedule([{ placeId: 'p1', start: '09:00', end: '10:00' }])),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// V2 - opening hours
// ---------------------------------------------------------------------------

describe('V2 opening hours', () => {
  it('V2-N1: rejects a stop outside opening hours', async () => {
    const found = await run(
      schedule([{ placeId: 'p1', start: '18:00', end: '19:00' }]),
    );

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'CLOSED', path: 'days[0].stops[0]' }),
    );
  });

  it('V2-N2: rejects a stop spanning the midday closure', async () => {
    // 11:30-13:30 crosses the 12:00-13:00 break, so it fits neither period.
    const found = await run(
      schedule([{ placeId: 'p1', start: '11:30', end: '13:30' }]),
    );

    expect(found).toContainEqual(expect.objectContaining({ code: 'CLOSED' }));
  });

  it('V2-N3: a place with no opening hours is never assumed open', async () => {
    // eval.mjs:265-268: "opening hours unknown" makes the place notCandidate,
    // and eval.mjs:466 reports PLACE_NOT_CANDIDATE.
    const found = await run(
      schedule([{ placeId: 'p1', start: '09:00', end: '10:00' }]),
      sources({ findPlace: async () => place({ openingHours: null }) }),
    );

    // Once: the same missing hours are one problem, and CLOSED is not claimed.
    expect(found).toEqual([
      expect.objectContaining({
        code: 'PLACE_NOT_CANDIDATE',
        path: 'days[0].stops[0]',
      }),
    ]);
  });

  it('V2-N4: an overnight stop that runs past closing is rejected', async () => {
    // Period 22:00-26:00 ends at 02:00; a stop to 02:30 does not fit.
    const found = await run(
      overnightSchedule('23:00', '02:30'),
      sources({
        findPlace: async () =>
          place({
            openingHours: buildTestOpeningHours({
              sun: [{ startMinute: 22 * 60, endMinute: 26 * 60 }],
            }),
          }),
      }),
    );

    expect(found).toContainEqual(expect.objectContaining({ code: 'CLOSED' }));
  });

  it('V2-N5: an overnight stop starting before opening is rejected', async () => {
    const found = await run(
      overnightSchedule('21:00', '23:00'),
      sources({
        findPlace: async () =>
          place({
            openingHours: buildTestOpeningHours({
              sun: [{ startMinute: 22 * 60, endMinute: 26 * 60 }],
            }),
          }),
      }),
    );

    expect(found).toContainEqual(expect.objectContaining({ code: 'CLOSED' }));
  });

  it('V2-P1: passes a stop inside an allowed period', async () => {
    expect(
      await codes(schedule([{ placeId: 'p1', start: '09:00', end: '10:00' }])),
    ).toEqual([]);
  });

  it('V2-P2: allows a stop ending exactly at closing', async () => {
    // eval.mjs:28 stopMayEndAtClosing: a stop ending at closing is inside.
    expect(
      await codes(schedule([{ placeId: 'p1', start: '11:00', end: '12:00' }])),
    ).toEqual([]);
  });

  it('V2-P3: honours an overnight period continuing into the next day', async () => {
    const overnight = place({
      openingHours: buildTestOpeningHours({
        sun: [{ startMinute: 20 * 60, endMinute: 26 * 60 }],
      }),
    });

    // Monday 00:30 is still inside Sunday's 20:00-02:00 period.
    const found = await run(
      schedule([{ placeId: 'p1', start: '00:30', end: '01:30' }], '2026-12-14'),
      sources({ findPlace: async () => overnight }),
    );

    expect(found).toEqual([]);
  });

  it('V2-P4: an overnight stop inside the overnight period is valid', async () => {
    // The defect this closes: 22:00-26:00 clipped to 1440 rejected 23:00-00:30.
    const found = await run(
      overnightSchedule('23:00', '00:30'),
      sources({
        findPlace: async () =>
          place({
            openingHours: buildTestOpeningHours({
              mon: [{ startMinute: 22 * 60, endMinute: 26 * 60 }],
            }),
          }),
      }),
    );

    expect(found).toEqual([]);
  });

  it('V2-P5: a second opening period is honoured', async () => {
    // The default fixture has 08:00-12:00 and 13:00-17:00.
    expect(
      await codes(schedule([{ placeId: 'p1', start: '14:00', end: '16:00' }])),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// V3 - motorbike travel time
// ---------------------------------------------------------------------------

describe('V3 travel time', () => {
  const twoStops = (secondStart: string) =>
    schedule([
      { placeId: 'p1', start: '09:00', end: '10:00' },
      { placeId: 'p2', start: secondStart, end: '11:30' },
    ]);

  it('V3-N1: rejects a gap shorter than the travel time', async () => {
    // 20 minutes are needed; the gap is 10.
    const found = await run(twoStops('10:10'));

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'TRAVEL_TIME',
        path: 'days[0].stops[1]',
      }),
    );
  });

  it('V3-P1: passes a gap equal to the travel time', async () => {
    // eval.mjs:515 `need > gap`: equal is enough.
    expect(await codes(twoStops('10:20'))).toEqual([]);
  });

  it('V3-N2: does not treat a missing route as zero minutes', async () => {
    const found = await run(
      twoStops('10:05'),
      sources({ travelMinutes: async () => null }),
    );

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'TRAVEL_TIME' }),
    );
  });

  it('V3-P2: keeps the matrix direction', async () => {
    const seen: string[] = [];

    await run(twoStops('10:20'), {
      ...sources(),
      travelMinutes: async (from, to) => {
        seen.push(`${from}->${to}`);
        return 20;
      },
    });

    expect(seen).toEqual(['p1->p2']);
  });

  it('V3-N3: an asymmetric route is judged in its own direction', async () => {
    // p1->p2 is fast, p2->p1 is slow: only the second schedule is rejected.
    const matrix: Record<string, number> = { 'p1->p2': 5, 'p2->p1': 90 };
    const src = sources({
      travelMinutes: async (from, to) => matrix[`${from}->${to}`] ?? null,
    });

    expect(await codes(twoStops('10:10'), src)).toEqual([]);

    const reversed = schedule([
      { placeId: 'p2', start: '09:00', end: '10:00' },
      { placeId: 'p1', start: '10:10', end: '11:30' },
    ]);

    expect(await codes(reversed, src)).toContainEqual('TRAVEL_TIME');
  });

  it('V3-N4: a stop starting before the previous one ends is rejected', async () => {
    const found = await run(twoStops('09:30'));

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'TRAVEL_TIME',
        message: expect.stringContaining('before'),
      }),
    );
  });

  it('V3-N5: the first leg from the starting point is checked when supplied', async () => {
    // eval.mjs:504-516: the day starts at req.startingPoint, at hours.from.
    const found = await run(
      schedule([{ placeId: 'p1', start: '09:10', end: '10:00' }]),
      sources({ travelMinutes: async () => 30 }),
      ASOF,
      { startingPoint: 'p2', fromMinute: 9 * 60 },
    );

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'TRAVEL_TIME',
        path: 'days[0].stops[0]',
      }),
    );
  });

  it('V3-P3: a sufficient first leg from the starting point passes', async () => {
    expect(
      await codes(
        schedule([{ placeId: 'p1', start: '09:30', end: '10:00' }]),
        sources({ travelMinutes: async () => 30 }),
        ASOF,
        { startingPoint: 'p2', fromMinute: 9 * 60 },
      ),
    ).toEqual([]);
  });

  it('V3-N6: a missing starting-point route is a violation, not zero', async () => {
    const found = await run(
      schedule([{ placeId: 'p1', start: '09:30', end: '10:00' }]),
      sources({ travelMinutes: async () => null }),
      ASOF,
      { startingPoint: 'not-in-matrix', fromMinute: 9 * 60 },
    );

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'TRAVEL_TIME' }),
    );
  });

  it('V3-P4: without a starting point the first leg is not checked', async () => {
    // A saved revision has no starting point, so nothing is claimed about
    // the leg before the first stop (the evaluator would have one).
    const seen: string[] = [];

    expect(
      await codes(
        schedule([
          { placeId: 'p1', start: '09:00', end: '10:00' },
          { placeId: 'p2', start: '10:20', end: '11:00' },
        ]),
        sources({
          travelMinutes: async (from, to) => {
            seen.push(`${from}->${to}`);
            return 20;
          },
        }),
      ),
    ).toEqual([]);
    expect(seen).toEqual(['p1->p2']);
  });

  it('V3-P5: a first stop before the hours start is exempt from the start leg', async () => {
    // eval.mjs:508 `!(first && s.a < req.fromMin)`.
    expect(
      await codes(
        schedule([{ placeId: 'p1', start: '08:00', end: '09:00' }]),
        sources({ travelMinutes: async () => 120 }),
        ASOF,
        { startingPoint: 'p2', fromMinute: 9 * 60 },
      ),
    ).toEqual([]);
  });

  it('V3-P6: each day is checked separately', async () => {
    const twoDays: Schedule = {
      days: [
        {
          date: '2026-12-14',
          stops: [
            {
              placeId: 'p1',
              startAt: '2026-12-14T09:00:00+07:00',
              endAt: '2026-12-14T10:00:00+07:00',
              selectedItems: [{ itemId: 'm1', quantity: 1, memberIds: ['u1'] }],
            },
          ],
        },
        {
          date: '2026-12-15',
          stops: [
            {
              placeId: 'p2',
              startAt: '2026-12-15T09:00:00+07:00',
              endAt: '2026-12-15T10:00:00+07:00',
              selectedItems: [{ itemId: 'm1', quantity: 1, memberIds: ['u1'] }],
            },
          ],
        },
      ],
    };

    // No leg is claimed between the last stop of one day and the first of
    // the next, and each day's start leg is its own.
    expect(
      await codes(
        twoDays,
        sources({
          findPlace: async (id) => place({ id, openingHours: ALL_DAY }),
          travelMinutes: async () => 0,
        }),
        ASOF,
        {
          startingPoint: 'p1',
          fromMinute: 9 * 60,
        },
      ),
    ).toEqual([]);
  });

  it('V3-P7: a day boundary is not a travel leg', async () => {
    // The same two stops on two days, with an impossible route between the
    // days: only the intra-day legs and start legs are ever asked for.
    const asked: string[] = [];

    await run(
      {
        days: [
          {
            date: '2026-12-14',
            stops: [
              {
                placeId: 'p1',
                startAt: '2026-12-14T09:00:00+07:00',
                endAt: '2026-12-14T10:00:00+07:00',
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['u1'] },
                ],
              },
            ],
          },
          {
            date: '2026-12-15',
            stops: [
              {
                placeId: 'p2',
                startAt: '2026-12-15T09:00:00+07:00',
                endAt: '2026-12-15T10:00:00+07:00',
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['u1'] },
                ],
              },
            ],
          },
        ],
      },
      sources({
        findPlace: async () =>
          place({
            openingHours: ALL_DAY,
          }),
        travelMinutes: async (from, to) => {
          asked.push(`${from}->${to}`);
          return 5;
        },
      }),
      ASOF,
      { startingPoint: 'p1', fromMinute: 9 * 60 },
    );

    expect(asked).toEqual(['p1->p1', 'p1->p2']);
  });

  it('V3-N7: a stop listed under another day is rejected', async () => {
    const found = await run(
      schedule([
        {
          placeId: 'p1',
          date: '2026-12-21',
          start: '09:00',
          end: '10:00',
        },
      ]),
    );

    expect(found).toEqual([
      expect.objectContaining({
        code: 'SCHEDULE_INVALID',
        path: 'days[0].stops[0].startAt',
      }),
    ]);
  });
});

// ---------------------------------------------------------------------------
// V5 - outdoor rain risk
// ---------------------------------------------------------------------------

describe('V5 outdoor rain risk', () => {
  const outdoor = () =>
    sources({
      findPlace: async () => place({ id: 'p2', indoorOutdoor: 'outdoor' }),
    });
  const oneStop = (placeId = 'p2', start = '09:00', end = '10:00') =>
    schedule([{ placeId, start, end }]);

  it('V5-N1: rejects an outdoor stop with rain above 60%', async () => {
    const found = await run(oneStop(), {
      ...outdoor(),
      rainAt: async () => 61,
    });

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'RAIN', path: 'days[0].stops[0]' }),
    );
  });

  it('V5-P1: passes exactly 60%', async () => {
    // eval.mjs:28 rainAbovePercent: 60 itself is allowed.
    expect(
      await codes(oneStop(), { ...outdoor(), rainAt: async () => 60 }),
    ).toEqual([]);
  });

  it('V5-P2: passes an indoor stop under the same rain', async () => {
    expect(
      await codes(oneStop('p1'), { ...sources(), rainAt: async () => 90 }),
    ).toEqual([]);
  });

  it('V5-P3: passes an outdoor stop below 60%', async () => {
    expect(
      await codes(oneStop(), { ...outdoor(), rainAt: async () => 59 }),
    ).toEqual([]);
  });

  it('V5-N2: fails safely when the forecast coverage is missing', async () => {
    const found = await run(oneStop(), {
      ...outdoor(),
      rainAt: async () => null,
    });

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'WEATHER_DATA_MISSING' }),
    );
  });

  it('V5-N3: an indoor stop never fails on missing rain data', async () => {
    expect(
      await codes(oneStop('p1'), { ...sources(), rainAt: async () => null }),
    ).toEqual([]);
  });

  it('V5-N4: a missing hour inside the stop is reported per hour', async () => {
    const asked: string[] = [];
    const found = await run(oneStop('p2', '09:00', '12:00'), {
      ...outdoor(),
      rainAt: async (date, hour) => {
        asked.push(`${date}#${hour}`);
        return hour === 10 ? null : 0;
      },
    });

    expect(asked).toEqual([`${DATE}#9`, `${DATE}#10`, `${DATE}#11`]);
    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'WEATHER_DATA_MISSING',
        message: expect.stringContaining('hour 10'),
      }),
    );
  });

  it('V5-P4: a stop ending on the hour does not touch that hour', async () => {
    // The half-open span [floor(start/60), ceil(end/60)) of eval.mjs:481.
    const asked: string[] = [];

    await run(oneStop('p2', '09:00', '10:00'), {
      ...outdoor(),
      rainAt: async (date, hour) => {
        asked.push(`${date}#${hour}`);
        return 0;
      },
    });

    expect(asked).toEqual([`${DATE}#9`]);
  });

  it('V5-P5: a last-covered-day stop is checked, the day after is not', async () => {
    // asOf is day 1, so asOf + 6 (2026-12-20) is the last covered day.
    const open = () =>
      sources({
        findPlace: async () =>
          place({ id: 'p2', indoorOutdoor: 'outdoor', openingHours: ALL_DAY }),
        rainAt: async () => 90,
      });
    const inside = await codes(
      schedule([{ placeId: 'p2', start: '09:00', end: '10:00' }], '2026-12-20'),
      open(),
    );
    const outside = await codes(
      schedule([{ placeId: 'p2', start: '09:00', end: '10:00' }], '2026-12-21'),
      open(),
    );

    expect(inside).toEqual(['RAIN']);
    expect(outside).toEqual([]);
  });

  it('V5-P6: a stop outside the forecast window is not a missing-data failure', async () => {
    // eval.mjs:478 `inForecast(req, s.date)`: outside it there is no rain rule.
    expect(
      await codes(
        schedule(
          [{ placeId: 'p2', start: '09:00', end: '10:00' }],
          '2026-12-21',
        ),
        { ...outdoor(), rainAt: async () => null },
      ),
    ).toEqual([]);
  });

  it('V5-N5: an overnight stop queries the next calendar date after midnight', async () => {
    const asked: string[] = [];

    await run(overnightSchedule('23:00', '01:00'), {
      ...outdoor(),
      rainAt: async (date, hour) => {
        asked.push(`${date}#${hour}`);
        return 0;
      },
    });

    // 23:00 on 12-14, then 00:00 on 12-15: never 12-14 hour 0 again.
    expect(asked).toEqual(['2026-12-14#23', '2026-12-15#0']);
  });

  it('V5-N6: rain after midnight on an overnight stop is judged on its own date', async () => {
    const found = await run(overnightSchedule('23:00', '01:00'), {
      ...outdoor(),
      rainAt: async (date, hour) =>
        date === '2026-12-15' && hour === 0 ? 80 : 0,
    });

    expect(found).toContainEqual(
      expect.objectContaining({
        code: 'RAIN',
        message: expect.stringContaining('2026-12-15 0:00 80%'),
      }),
    );
  });

  it('V5-N7: an unusable forecast anchor is reported, not skipped', async () => {
    const found = await run(oneStop(), outdoor(), 'not-a-date');

    expect(found).toContainEqual(
      expect.objectContaining({ code: 'WEATHER_DATA_MISSING' }),
    );
  });
});
