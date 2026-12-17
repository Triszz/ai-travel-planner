import { describe, expect, it } from 'vitest';

import { calculateBudget, type BudgetInput } from './budget-calculator.js';
import type { Schedule } from './schedule.js';

/**
 * V4 differential tests: `calculateBudget` against `eval.mjs`.
 *
 * The reference below is a direct transcription of the evaluator's money
 * code, kept independent of the production calculator so a shared mistake
 * cannot hide:
 *
 * - `eval.mjs:485-498`: a stop's ticket is paid by every member, then each
 *   item is `item.price * (e.qty ?? 1)` charged **in full** to every member
 *   in `e.for` (`addCost`); `e.for` defaults to every member.
 * - `eval.mjs:533`: the group total is the sum of the per-member spending
 *   (`[...spent.values()].reduce((a, b) => a + b, 0)`), not the sum of the
 *   item prices.
 * - `eval.mjs:405-414` (`limitOf`, the default `lowest` reading): every member
 *   is compared against `Math.min(...caps)`; with no cap at all only the
 *   group total binds.
 * - `eval.mjs:530-535`: a member is over when `got > limit`, and the group is
 *   over when `sum > total`; equality passes.
 *
 * Everything is integer VND, so no rounding can differ.
 */

interface RefMember {
  readonly id: string;
  readonly cap: number | null;
}

interface RefItem {
  readonly place: string;
  readonly item: string;
  readonly price: number;
}

interface RefStopItem {
  readonly item: string;
  readonly qty?: number;
  /** The members who pay; absent means every member. */
  readonly for?: readonly string[];
}

interface RefStop {
  readonly place: string;
  readonly items: readonly RefStopItem[];
}

interface RefPlan {
  readonly stops: readonly RefStop[];
  readonly members: readonly RefMember[];
  readonly items: readonly RefItem[];
  readonly groupTotal: number | null;
}

function evalReference(plan: RefPlan) {
  const memberIds = plan.members.map((member) => member.id);
  const spent = new Map<string, number>(memberIds.map((id) => [id, 0]));
  const prices = new Map(
    plan.items.map((item) => [`${item.place}|${item.item}`, item.price]),
  );

  for (const stop of plan.stops) {
    for (const entry of stop.items) {
      const who = entry.for ?? memberIds;
      const unit = prices.get(`${stop.place}|${entry.item}`);

      if (unit === undefined) {
        throw new Error('the reference plan must price every item');
      }

      for (const id of who) {
        spent.set(id, spent.get(id)! + unit * (entry.qty ?? 1));
      }
    }
  }

  const caps = plan.members
    .map((member) => member.cap)
    .filter((cap): cap is number => cap !== null);
  const lowest = caps.length ? Math.min(...caps) : null;
  const sum = [...spent.values()].reduce((total, amount) => total + amount, 0);

  return {
    spent,
    sum,
    lowest,
    overMembers:
      lowest === null ? [] : memberIds.filter((id) => spent.get(id)! > lowest),
    overGroup: plan.groupTotal !== null && sum > plan.groupTotal,
  };
}

/** The same plan, as the schedule and the budget input the backend sees. */
function toBackend(plan: RefPlan): BudgetInput {
  const schedule: Schedule = {
    days: [
      {
        date: '2026-12-14',
        stops: plan.stops.map((stop, index) => ({
          placeId: stop.place,
          startAt: `2026-12-14T${String(9 + index).padStart(2, '0')}:00:00+07:00`,
          endAt: `2026-12-14T${String(9 + index).padStart(2, '0')}:30:00+07:00`,
          selectedItems: stop.items.map((entry) => ({
            itemId: entry.item,
            quantity: entry.qty ?? 1,
            memberIds: [...(entry.for ?? plan.members.map((m) => m.id))],
          })),
        })),
      },
    ],
  };

  return {
    schedule,
    members: plan.members.map((member) => ({
      memberId: member.id,
      spendingCapVnd: member.cap,
    })),
    pricedItems: plan.items.map((item) => ({
      placeId: item.place,
      itemId: item.item,
      unitPriceVnd: item.price,
    })),
    groupBudgetVnd: plan.groupTotal,
  };
}

/** Runs both and asserts they agree, returning the backend result. */
function expectParity(plan: RefPlan) {
  const reference = evalReference(plan);
  const result = calculateBudget(toBackend(plan));

  expect(result.groupTotal).toBe(reference.sum);

  for (const [id, amount] of reference.spent) {
    expect(result.memberSpending).toContainEqual(
      expect.objectContaining({ memberId: id, amount }),
    );
  }

  expect(result.lowestMemberSpendingCap).toBe(reference.lowest);
  expect(result.withinMemberCaps).toBe(reference.overMembers.length === 0);
  expect(result.withinGroupBudget).toBe(!reference.overGroup);
  expect(result.passed).toBe(
    reference.overMembers.length === 0 && !reference.overGroup,
  );

  return result;
}

const ITEM = { place: 'p1', item: 'm1', price: 100_000 } as const;

describe('V4 parity with eval.mjs', () => {
  it('V4-P1: a single-person plan within its budget', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', qty: 2 }] }],
      members: [{ id: 'me', cap: null }],
      items: [ITEM],
      groupTotal: null,
    };

    const result = expectParity(plan);

    expect(result.groupTotal).toBe(200_000);
    expect(result.passed).toBe(true);
  });

  it('V4-N1: a single-person plan over its budget', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', qty: 2 }] }],
      members: [{ id: 'me', cap: 150_000 }],
      items: [ITEM],
      groupTotal: 150_000,
    };

    const result = expectParity(plan);

    expect(result.withinMemberCaps).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('V4-N2: every member within their own cap, the group over its total', () => {
    // Each member spends 100,000 and has a 200,000 cap, but the group total
    // is 150,000: the sum of the parts is what the evaluator compares.
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a', 'b'] }] }],
      members: [
        { id: 'a', cap: 200_000 },
        { id: 'b', cap: 200_000 },
      ],
      items: [ITEM],
      groupTotal: 150_000,
    };

    const result = expectParity(plan);

    expect(result.groupTotal).toBe(200_000);
    expect(result.withinMemberCaps).toBe(true);
    expect(result.withinGroupBudget).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('V4-N3: one member over the lowest cap, though under their own', () => {
    // b has a 500,000 cap but a spends 400,000 against the group's 100,000
    // lowest cap: the lowest cap binds everyone (eval.mjs:411).
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a'] }] }],
      members: [
        { id: 'a', cap: 500_000 },
        { id: 'b', cap: 100_000 },
      ],
      items: [{ place: 'p1', item: 'm1', price: 400_000 }],
      groupTotal: 5_000_000,
    };

    const result = expectParity(plan);

    expect(result.lowestMemberSpendingCap).toBe(100_000);
    expect(result.withinMemberCaps).toBe(false);
  });

  it('V4-P2: a shared item is charged in full to each member', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a', 'b', 'c'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: null },
        { id: 'c', cap: null },
      ],
      items: [{ place: 'p1', item: 'm1', price: 60_000 }],
      groupTotal: 180_000,
    };

    const result = expectParity(plan);

    // 60,000 each, 180,000 for the group: never 60,000 once.
    expect(result.groupTotal).toBe(180_000);
    expect(result.memberSpending.map((m) => m.amount)).toEqual([
      60_000, 60_000, 60_000,
    ]);
  });

  it('V4-P3: quantity and several items across stops', () => {
    const plan: RefPlan = {
      stops: [
        { place: 'p1', items: [{ item: 'm1', qty: 3, for: ['a', 'b'] }] },
        { place: 'p2', items: [{ item: 'm2', qty: 2, for: ['a'] }] },
        { place: 'p2', items: [{ item: 'm3' }] },
      ],
      members: [
        { id: 'a', cap: 1_000_000 },
        { id: 'b', cap: 800_000 },
      ],
      items: [
        { place: 'p1', item: 'm1', price: 50_000 },
        { place: 'p2', item: 'm2', price: 20_000 },
        { place: 'p2', item: 'm3', price: 10_000 },
      ],
      groupTotal: 2_000_000,
    };

    const result = expectParity(plan);

    // a: 150,000 + 40,000 + 10,000 = 200,000; b: 150,000 + 10,000 = 160,000.
    expect(result.memberSpending).toEqual([
      { memberId: 'a', amount: 200_000, withinCap: true },
      { memberId: 'b', amount: 160_000, withinCap: true },
    ]);
    expect(result.groupTotal).toBe(360_000);
  });

  it('V4-P4: exactly on the group total and on the lowest cap passes', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a', 'b'] }] }],
      members: [
        { id: 'a', cap: 60_000 },
        { id: 'b', cap: 60_000 },
      ],
      items: [{ place: 'p1', item: 'm1', price: 60_000 }],
      groupTotal: 120_000,
    };

    const result = expectParity(plan);

    expect(result.groupTotal).toBe(120_000);
    expect(result.withinGroupBudget).toBe(true);
    expect(result.withinMemberCaps).toBe(true);
    expect(result.passed).toBe(true);
  });

  it('V4-N4: one VND over the group total fails', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a', 'b'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: null },
      ],
      items: [{ place: 'p1', item: 'm1', price: 60_000 }],
      groupTotal: 119_999,
    };

    expect(expectParity(plan).withinGroupBudget).toBe(false);
  });

  it('V4-N5: one VND over the lowest cap fails', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a'] }] }],
      members: [
        { id: 'a', cap: 60_001 },
        { id: 'b', cap: 60_000 },
      ],
      items: [{ place: 'p1', item: 'm1', price: 60_001 }],
      groupTotal: 1_000_000,
    };

    expect(expectParity(plan).withinMemberCaps).toBe(false);
  });

  it('V4-P5: a member with no cap is still limited by the lowest cap', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: 50_000 },
      ],
      items: [{ place: 'p1', item: 'm1', price: 10_000 }],
      groupTotal: 1_000_000,
    };

    const result = expectParity(plan);

    expect(result.lowestMemberSpendingCap).toBe(50_000);
    expect(result.withinMemberCaps).toBe(true);
  });

  it('V4-P6: no cap at all leaves only the group total binding', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a', 'b'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: null },
      ],
      items: [{ place: 'p1', item: 'm1', price: 1_000_000 }],
      groupTotal: 2_000_000,
    };

    const result = expectParity(plan);

    expect(result.lowestMemberSpendingCap).toBeNull();
    expect(result.withinMemberCaps).toBe(true);
    expect(result.withinGroupBudget).toBe(true);
  });

  it('V4-P7: a zero cap is a real cap, not "no cap"', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: 0 },
      ],
      items: [{ place: 'p1', item: 'm1', price: 1 }],
      groupTotal: 1_000_000,
    };

    const result = expectParity(plan);

    expect(result.lowestMemberSpendingCap).toBe(0);
    expect(result.withinMemberCaps).toBe(false);
  });

  it('V4-P8: an unassigned member spends nothing', () => {
    const plan: RefPlan = {
      stops: [{ place: 'p1', items: [{ item: 'm1', for: ['a'] }] }],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: null },
      ],
      items: [ITEM],
      groupTotal: 1_000_000,
    };

    const result = expectParity(plan);

    expect(result.memberSpending).toContainEqual({
      memberId: 'b',
      amount: 0,
      withinCap: true,
    });
  });

  it('V4-P9: the same item twice in one stop is charged twice', () => {
    // The per-member form of a shared item. The evaluator charges each entry,
    // so both members pay the full price, exactly as with one shared entry.
    const plan: RefPlan = {
      stops: [
        {
          place: 'p1',
          items: [
            { item: 'm1', for: ['a'] },
            { item: 'm1', for: ['b'] },
          ],
        },
      ],
      members: [
        { id: 'a', cap: null },
        { id: 'b', cap: null },
      ],
      items: [ITEM],
      groupTotal: 1_000_000,
    };

    const result = expectParity(plan);

    expect(result.groupTotal).toBe(200_000);
    expect(result.memberSpending.map((m) => m.amount)).toEqual([
      100_000, 100_000,
    ]);
  });

  it('V4-P10: the same item in two stops is charged in both', () => {
    const plan: RefPlan = {
      stops: [
        { place: 'p1', items: [{ item: 'm1', for: ['a'] }] },
        { place: 'p1', items: [{ item: 'm1', qty: 2, for: ['a'] }] },
      ],
      members: [{ id: 'a', cap: null }],
      items: [ITEM],
      groupTotal: 1_000_000,
    };

    const result = expectParity(plan);

    // 100,000 + 2 x 100,000: every entry contributes.
    expect(result.groupTotal).toBe(300_000);
    expect(result.memberSpending).toEqual([
      { memberId: 'a', amount: 300_000, withinCap: true },
    ]);
  });
});
