import { describe, expect, it } from 'vitest';

import type { MenuItem, Place } from '../../places/domain/place.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import { computeCostTool } from './compute-cost.tool.js';
import { buildParticipantAliases } from '../domain/member-aliases.js';

const hours = buildOpeningHours({
  mon: [['09:00', '17:00']],
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
  sat: [['09:00', '17:00']],
  sun: [['09:00', '17:00']],
});

function item(itemId: string, priceVnd: number): MenuItem {
  return { itemId, placeId: 'p001', name: itemId, kind: 'food', priceVnd };
}

function place(menuItems: MenuItem[]): PlaceWithMenu {
  const base: Place = {
    id: 'p001',
    name: 'Museum',
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A museum',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60_000,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: hours,
    openingHoursNote: null,
    interests: [],
    sources: [],
  };

  return { ...base, menuItems };
}

const context = { userId: 'u1', groupId: 'g1' };

const stop = {
  date: '2026-12-14',
  place: 'p001',
  start: '09:00',
  end: '10:00',
  items: [{ item: 'p001-m1', qty: 1, for: ['me', 'm1'] }],
};

function tool() {
  return computeCostTool({
    findPlace: async () => place([item('p001-m1', 100_000)]),
    findMembers: async () => [
      {
        groupId: 'g1',
        userId: 'u1',
        status: 'active',
        spendingCapVnd: 500_000,
      },
      {
        groupId: 'g1',
        userId: 'u2',
        status: 'active',
        spendingCapVnd: 300_000,
      },
    ],
    findGroup: async () =>
      ({
        id: 'g1',
        name: 'G',
        budgetVnd: 1_000_000,
        ownerId: 'u1',
        members: [],
      }) as never,
  });
}

describe('compute_cost', () => {
  it('CC-01: charges the full price to each member and reports the group total', async () => {
    const result = await tool().run({ stops: [stop] }, context);

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data).toMatchObject({
      currency: 'VND',
      // Corrected in M3-R5 (D-1): two members are assigned the 100,000 item, so
      // the group spends 200,000 — the sum of the per-member charges.
      groupTotal: 200_000,
      effectiveCapVnd: 300_000,
      groupBudgetVnd: 1_000_000,
      passed: true,
    });
    expect(result.ok && result.data.perMember).toEqual([
      {
        memberId: 'u1',
        amount: 100_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
      {
        memberId: 'u2',
        amount: 100_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
    ]);
  });

  it('CC-02: qty multiplies the charge', async () => {
    const result = await tool().run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 2, for: ['me'] }] }],
      },
      context,
    );

    expect(result.ok && result.data.groupTotal).toBe(200_000);
  });

  it('CC-03: a model-supplied price is rejected as an unknown key', () => {
    expect(
      tool().parse({
        stops: [{ ...stop, items: [{ item: 'p001-m1', price: 1 }] }],
      }),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });

  it('CC-04: an unknown item is ITEM_NOT_FOUND, never a guessed price', async () => {
    const t = computeCostTool({
      findPlace: async () => place([item('p001-m1', 100_000)]),
      findMembers: async () => [
        { groupId: 'g1', userId: 'u1', status: 'active', spendingCapVnd: null },
      ],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    });

    const result = await t.run(
      {
        stops: [{ ...stop, items: [{ item: 'p999-m9', qty: 1, for: ['me'] }] }],
      },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('CC-05: a member outside the group is rejected', async () => {
    const result = await tool().run(
      {
        stops: [
          { ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['stranger'] }] },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-06: an over-cap member fails, and a null cap never becomes 0', async () => {
    const t = computeCostTool({
      findPlace: async () => place([item('p001-m1', 400_000)]),
      findMembers: async () => [
        { groupId: 'g1', userId: 'u1', status: 'active', spendingCapVnd: null },
        {
          groupId: 'g1',
          userId: 'u2',
          status: 'active',
          spendingCapVnd: 100_000,
        },
      ],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    });

    const result = await t.run({ stops: [stop] }, context);

    expect(result.ok && result.data.effectiveCapVnd).toBe(100_000);
    expect(result.ok && result.data.passed).toBe(false);
  });

  it('CC-27: the description tells the model to send an array, not a JSON string', () => {
    // What the model actually reads: the tool description plus the array
    // schema. A description that says "JSON string" made the model serialize
    // the stops, which eval.mjs scores as a wrong call.
    const t = tool();

    expect(t.description).toContain('stops is an array');
    expect(t.description).not.toMatch(/JSON string/i);
    expect(t.arguments.stops).toMatchObject({ kind: 'array' });
  });

  it('CC-07: rejects a missing stops argument and identity keys', () => {
    const t = tool();

    expect(t.parse({})).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(t.parse({ stops: [stop], userId: 'u2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  /**
   * Section 10 of the M3-R2 brief: security and cost regressions that no
   * existing case covers. `CC-01` and `CC-02` prove the happy path; these fix
   * the boundaries around it.
   */
  it('CC-08: an inactive member is not a member the cost may charge', async () => {
    const t = computeCostTool({
      findPlace: async () => place([item('p001-m1', 100_000)]),
      findMembers: async () => [
        { groupId: 'g1', userId: 'u1', status: 'active', spendingCapVnd: null },
        {
          groupId: 'g1',
          userId: 'u2',
          status: 'inactive',
          spendingCapVnd: null,
        },
      ],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    });

    const result = await t.run(
      {
        stops: [
          { ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me', 'm1'] }] },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-09: an individual request costs just the caller, with no group budget', async () => {
    // An individual request has one participant (`me`) and no group budget to
    // compare against, so `groupBudgetVnd` is null rather than a made-up limit.
    const result = await tool().run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me'] }] }],
      },
      {
        userId: 'u1',
        groupId: null,
      },
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data).toMatchObject({
      currency: 'VND',
      groupTotal: 100_000,
      groupBudgetVnd: null,
      withinGroupBudget: true,
      passed: true,
    });
    expect(result.ok && result.data.perMember).toEqual([
      {
        memberId: 'u1',
        amount: 100_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
    ]);
  });

  it('CC-09b: an individual request still rejects a foreign member alias', async () => {
    const result = await tool().run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['m1'] }] }],
      },
      { userId: 'u1', groupId: null },
    );

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-10: a group with no active member is NOT_AUTHORIZED', async () => {
    const t = computeCostTool({
      findPlace: async () => place([item('p001-m1', 100_000)]),
      findMembers: async () => [],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    });

    expect(await t.run({ stops: [stop] }, context)).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('CC-11: the ticket is charged once, never ticket_price_vnd plus the item', async () => {
    // The place has ticketPriceVnd = 60,000 and one ticket item at 100,000.
    // The README forbids adding both: only the menu item is charged.
    const result = await tool().run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me'] }] }],
      },
      context,
    );

    expect(result.ok && result.data.groupTotal).toBe(100_000);
    // u1 pays; u2 is listed with nothing, because perMember covers the group.
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 100_000 },
      { memberId: 'u2', amount: 0 },
    ]);
  });

  it('CC-12: a zero cap is a real cap, not "no cap"', async () => {
    const t = computeCostTool({
      findPlace: async () => place([item('p001-m1', 100_000)]),
      findMembers: async () => [
        { groupId: 'g1', userId: 'u1', status: 'active', spendingCapVnd: 0 },
      ],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    });

    const result = await t.run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me'] }] }],
      },
      context,
    );

    expect(result.ok && result.data.effectiveCapVnd).toBe(0);
    expect(result.ok && result.data.passed).toBe(false);
    expect(result.ok && result.data.perMember[0]).toMatchObject({
      amount: 100_000,
      withinOwnCap: false,
    });
  });

  it('CC-13: a negative amount cannot enter the calculation', () => {
    const t = tool();

    expect(
      t.parse({ stops: [{ ...stop, items: [{ item: 'p001-m1', qty: -1 }] }] }),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(
      t.parse({ stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 0 }] }] }),
    ).toMatchObject({ ok: false, code: 'SCHEMA' });
  });
});

/**
 * D-2 (M3-R4 audit): `compute_cost` compared the `for` entries against raw
 * user ids, so the contract's request aliases (`me`, `m1`, ...) were refused
 * with `NOT_AUTHORIZED`. `agent-tools-contract.md` §2.2/§2.3 and
 * `docs/DECISIONS.md` require aliases, so a model that follows the contract
 * could never call the one tool that owns the money.
 *
 * The alias map is the same request-scoped mapping `get_profile` uses
 * (`participantAliases` in the composition root); this file drives it through
 * the tool's own `findAliases` source, so the two cannot drift apart.
 */
describe('compute_cost member aliases (D-2)', () => {
  /**
   * The alias map of one authenticated request.
   *
   * `me` is the caller; the other active members become `m1`, `m2`, ... in the
   * composition root's stable order (`buildParticipantAliases`). The map is
   * rebuilt per caller, exactly as the per-request registry is.
   */
  const eligibleUserIds = ['u1', 'u2', 'u3'];

  function aliasesFor(callerUserId: string) {
    return buildParticipantAliases(
      callerUserId,
      eligibleUserIds.map((userId) => ({ userId, status: 'active' })),
    );
  }

  function aliasTool(
    members: {
      groupId: string;
      userId: string;
      status: 'active' | 'inactive';
    }[] = [
      { groupId: 'g1', userId: 'u1', status: 'active' },
      { groupId: 'g1', userId: 'u2', status: 'active' },
      { groupId: 'g1', userId: 'u3', status: 'active' },
    ],
  ) {
    return computeCostTool({
      findPlace: async () => place([item('p001-m1', 60_000)]),
      findMembers: async () =>
        members.map((member) => ({ ...member, spendingCapVnd: null })),
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
      findAliases: async (userId) => aliasesFor(userId),
    });
  }

  const oneStop = (members: string[]) => [
    { ...stop, items: [{ item: 'p001-m1', qty: 1, for: members }] },
  ];

  it('CC-14: for ["me"] charges the caller only', async () => {
    const result = await aliasTool().run({ stops: oneStop(['me']) }, context);

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.perMember).toEqual([
      {
        memberId: 'u1',
        amount: 60_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
      {
        memberId: 'u2',
        amount: 0,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
      {
        memberId: 'u3',
        amount: 0,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
    ]);
    expect(result.ok && result.data.groupTotal).toBe(60_000);
  });

  it('CC-15: for ["me", "m1"] charges both aliases and sums the group total', async () => {
    const result = await aliasTool().run(
      { stops: oneStop(['me', 'm1']) },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.perMember).toEqual([
      {
        memberId: 'u1',
        amount: 60_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
      {
        memberId: 'u2',
        amount: 60_000,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
      {
        memberId: 'u3',
        amount: 0,
        withinOwnCap: true,
        withinEffectiveCap: true,
      },
    ]);
    // Two members pay the full 60,000, so the group spends 120,000 (D-1).
    expect(result.ok && result.data.groupTotal).toBe(120_000);
  });

  it('CC-16: every eligible alias resolves, and the group total follows', async () => {
    const result = await aliasTool().run(
      { stops: oneStop(['me', 'm1', 'm2']) },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(
      result.ok && result.data.perMember.map((entry) => entry.amount),
    ).toEqual([60_000, 60_000, 60_000]);
    expect(result.ok && result.data.groupTotal).toBe(180_000);
  });

  it('CC-17: an unknown alias is NOT_AUTHORIZED', async () => {
    const result = await aliasTool().run({ stops: oneStop(['m9']) }, context);

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-18: a raw user id is never accepted as an alias', async () => {
    const result = await aliasTool().run({ stops: oneStop(['u2']) }, context);

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-19: an alias of another request or group is NOT_AUTHORIZED', async () => {
    // The alias map of this request only knows me/m1/m2.
    const result = await aliasTool().run({ stops: oneStop(['m3']) }, context);

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-20: an alias of an inactive member is NOT_AUTHORIZED', async () => {
    const result = await aliasTool([
      { groupId: 'g1', userId: 'u1', status: 'active' },
      { groupId: 'g1', userId: 'u2', status: 'inactive' },
      { groupId: 'g1', userId: 'u3', status: 'active' },
    ]).run({ stops: oneStop(['m1']) }, context);

    expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('CC-21: the aliases are scoped to the caller session, not to the arguments', async () => {
    // The same alias tool, called by u2: `me` must become u2, never u1.
    const result = await aliasTool().run(
      { stops: oneStop(['me']) },
      { userId: 'u2', groupId: 'g1' },
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 0 },
      { memberId: 'u2', amount: 60_000 },
      { memberId: 'u3', amount: 0 },
    ]);
  });

  it('CC-22: the same menu item listed twice is charged twice, not rejected', async () => {
    // One item charged to two participants as two separate entries. The
    // evaluator (`eval.mjs:490-497`) charges every entry, so the tool must
    // too: the price is registered once, each entry is charged.
    const result = await tool().run(
      {
        stops: [
          {
            ...stop,
            items: [
              { item: 'p001-m1', qty: 1, for: ['me'] },
              { item: 'p001-m1', qty: 1, for: ['m1'] },
            ],
          },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.groupTotal).toBe(200_000);
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 100_000 },
      { memberId: 'u2', amount: 100_000 },
    ]);
  });

  it('CC-23: one shared entry charges the full price to every named member', async () => {
    // Case A: `for: [me, m1]` is one entry, and each member pays in full.
    const result = await tool().run(
      {
        stops: [
          { ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me', 'm1'] }] },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.groupTotal).toBe(200_000);
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 100_000 },
      { memberId: 'u2', amount: 100_000 },
    ]);
  });

  it('CC-24: two entries for one item cost the same as one shared entry', async () => {
    // Case B: the per-member form and the shared form must agree.
    const shared = await tool().run(
      {
        stops: [
          { ...stop, items: [{ item: 'p001-m1', qty: 1, for: ['me', 'm1'] }] },
        ],
      },
      context,
    );
    const split = await tool().run(
      {
        stops: [
          {
            ...stop,
            items: [
              { item: 'p001-m1', qty: 1, for: ['me'] },
              { item: 'p001-m1', qty: 1, for: ['m1'] },
            ],
          },
        ],
      },
      context,
    );

    expect(shared).toMatchObject({ ok: true });
    expect(split).toMatchObject({ ok: true });
    expect(split.ok && split.data.groupTotal).toBe(
      shared.ok ? shared.data.groupTotal : -1,
    );
    expect(split.ok && split.data.perMember).toEqual(
      shared.ok ? shared.data.perMember : [],
    );
  });

  it('CC-25: qty 2 charges the assigned member twice the price', async () => {
    // Case C.
    const result = await tool().run(
      {
        stops: [{ ...stop, items: [{ item: 'p001-m1', qty: 2, for: ['me'] }] }],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.groupTotal).toBe(200_000);
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 200_000 },
      { memberId: 'u2', amount: 0 },
    ]);
  });

  it('CC-26: the same item in two stops is charged in both', async () => {
    // Case D.
    const result = await tool().run(
      {
        stops: [
          {
            ...stop,
            items: [{ item: 'p001-m1', qty: 1, for: ['me'] }],
          },
          {
            ...stop,
            start: '11:00',
            end: '12:00',
            items: [{ item: 'p001-m1', qty: 1, for: ['me'] }],
          },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data.groupTotal).toBe(200_000);
    expect(result.ok && result.data.perMember).toMatchObject([
      { memberId: 'u1', amount: 200_000 },
      { memberId: 'u2', amount: 0 },
    ]);
  });
});
