import { describe, expect, it } from 'vitest';

import {
  BudgetCalculationError,
  calculateBudget,
  type BudgetInput,
} from './budget-calculator.js';
import type { Schedule } from './schedule.js';

const schedule: Schedule = {
  days: [
    {
      date: '2026-11-28',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-11-28T08:00:00+07:00',
          endAt: '2026-11-28T09:30:00+07:00',
          selectedItems: [
            {
              itemId: 'item-001',
              quantity: 1,
              memberIds: ['user-a', 'user-c'],
            },
          ],
        },
      ],
    },
  ],
};

const members = [
  { memberId: 'user-a', spendingCapVnd: 500_000 },
  { memberId: 'user-b', spendingCapVnd: 300_000 },
  { memberId: 'user-c', spendingCapVnd: 400_000 },
];

const pricedItems = [
  {
    placeId: 'place-001',
    itemId: 'item-001',
    unitPriceVnd: 100_000,
  },
];

function createInput(overrides: Partial<BudgetInput> = {}): BudgetInput {
  return {
    schedule,
    members,
    pricedItems,
    groupBudgetVnd: 1_000_000,
    ...overrides,
  };
}

describe('calculateBudget', () => {
  it('BUDGET-001: charges each assigned member the full item cost', () => {
    const result = calculateBudget(createInput());

    // Two members are assigned the 100,000 VND item, so the group spends
    // 200,000 VND: the sum of the per-member charges (D-1).
    expect(result.groupTotal).toBe(200_000);
    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 100_000, withinCap: true },
      { memberId: 'user-b', amount: 0, withinCap: true },
      { memberId: 'user-c', amount: 100_000, withinCap: true },
    ]);
  });

  it('BUDGET-002: reports the lowest active member spending cap', () => {
    const result = calculateBudget(createInput());

    expect(result.lowestMemberSpendingCap).toBe(300_000);
    expect(result.withinMemberCaps).toBe(true);
  });

  it('BUDGET-003: charges the full odd price to each assigned member', () => {
    const input = createInput({
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 100_001,
        },
      ],
    });

    const result = calculateBudget(input);

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 100_001, withinCap: true },
      { memberId: 'user-b', amount: 0, withinCap: true },
      { memberId: 'user-c', amount: 100_001, withinCap: true },
    ]);

    // Restored in M3-R5: M3-R3 deleted this invariant, which is exactly the
    // assertion that would have caught D-1 (the group total is the sum of what
    // the members are charged, per eval.mjs addCost + OVER_TOTAL).
    expect(
      result.memberSpending.reduce((total, member) => total + member.amount, 0),
    ).toBe(result.groupTotal);
    expect(result.groupTotal).toBe(200_002);
  });

  it('BUDGET-004: rejects an assigned member who is not active', () => {
    const input = createInput({
      schedule: {
        days: [
          {
            ...schedule.days[0],
            stops: [
              {
                ...schedule.days[0].stops[0],
                selectedItems: [
                  {
                    itemId: 'item-001',
                    quantity: 1,
                    memberIds: ['unknown-user'],
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('member-not-active'),
    );
  });

  it('BUDGET-005: rejects an item without a backend price', () => {
    const input = createInput({ pricedItems: [] });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('item-price-not-found'),
    );
  });

  it('BUDGET-006: fails when a member exceeds the lowest group cap', () => {
    const expensiveSchedule: Schedule = {
      days: [
        {
          date: '2026-11-28',
          stops: [
            {
              placeId: 'place-001',
              startAt: '2026-11-28T08:00:00+07:00',
              endAt: '2026-11-28T09:30:00+07:00',
              selectedItems: [
                {
                  itemId: 'item-001',
                  quantity: 1,
                  memberIds: ['user-a'],
                },
              ],
            },
          ],
        },
      ],
    };

    const result = calculateBudget(
      createInput({
        schedule: expensiveSchedule,
        members: [
          { memberId: 'user-a', spendingCapVnd: 300_000 },
          { memberId: 'user-b', spendingCapVnd: 500_000 },
          { memberId: 'user-c', spendingCapVnd: 400_000 },
        ],
        pricedItems: [
          {
            placeId: 'place-001',
            itemId: 'item-001',
            unitPriceVnd: 350_000,
          },
        ],
      }),
    );

    expect(result.lowestMemberSpendingCap).toBe(300_000);
    expect(result.memberSpending[0]).toEqual({
      memberId: 'user-a',
      amount: 350_000,
      withinCap: false,
    });
    expect(result.withinMemberCaps).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('BUDGET-007: fails when the group total exceeds the group budget', () => {
    // The group spends 200,000 VND (two members on a 100,000 VND item).
    const result = calculateBudget(createInput({ groupBudgetVnd: 150_000 }));

    expect(result.groupTotal).toBe(200_000);
    expect(result.withinGroupBudget).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('BUDGET-008: passes when both group and member limits are satisfied', () => {
    const result = calculateBudget(createInput());

    expect(result.withinGroupBudget).toBe(true);
    expect(result.withinMemberCaps).toBe(true);
    expect(result.passed).toBe(true);
  });

  it('BUDGET-009: rejects a group without active members', () => {
    expect(() => calculateBudget(createInput({ members: [] }))).toThrow(
      new BudgetCalculationError('no-active-members'),
    );
  });

  it('BUDGET-010: rejects a negative backend item price', () => {
    const input = createInput({
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: -1,
        },
      ],
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('invalid-item-price'),
    );
  });

  it('BUDGET-011: rejects conflicting backend prices for the same item', () => {
    const input = createInput({
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 100_000,
        },
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 120_000,
        },
      ],
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('duplicate-item-price'),
    );
  });

  it('BUDGET-011b: the same item registered twice at the same price is not an error', () => {
    // The schedule may name one item in several entries; the registration is
    // deduplicated, the charging is not (eval.mjs charges every entry).
    const input = createInput({
      schedule: {
        days: [
          {
            date: '2026-11-28',
            stops: [
              {
                placeId: 'place-001',
                startAt: '2026-11-28T08:00:00+07:00',
                endAt: '2026-11-28T09:30:00+07:00',
                selectedItems: [
                  { itemId: 'item-001', quantity: 1, memberIds: ['user-a'] },
                  { itemId: 'item-001', quantity: 1, memberIds: ['user-b'] },
                ],
              },
            ],
          },
        ],
      },
      pricedItems: [
        { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 100_000 },
        { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 100_000 },
      ],
    });

    const result = calculateBudget(input);

    // Each entry is charged on its own: a and b pay 100,000 each.
    expect(result.groupTotal).toBe(200_000);
    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 100_000, withinCap: true },
      { memberId: 'user-b', amount: 100_000, withinCap: true },
      { memberId: 'user-c', amount: 0, withinCap: true },
    ]);
  });

  it('BUDGET-012: rejects duplicate active group members', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: 500_000 },
        { memberId: 'user-a', spendingCapVnd: 300_000 },
      ],
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('invalid-group-members'),
    );
  });

  it('BUDGET-013: rejects an item cost that exceeds safe integer range', () => {
    const input = createInput({
      schedule: {
        days: [
          {
            date: '2026-11-28',
            stops: [
              {
                placeId: 'place-001',
                startAt: '2026-11-28T08:00:00+07:00',
                endAt: '2026-11-28T09:30:00+07:00',
                selectedItems: [
                  {
                    itemId: 'item-001',
                    quantity: 2,
                    memberIds: ['user-a'],
                  },
                ],
              },
            ],
          },
        ],
      },
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: Number.MAX_SAFE_INTEGER,
        },
      ],
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('item-cost-overflow'),
    );
  });

  it('BUDGET-014: rejects a fractional backend item price', () => {
    const input = createInput({
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 100_000.5,
        },
      ],
    });

    expect(() => calculateBudget(input)).toThrow(
      new BudgetCalculationError('invalid-item-price'),
    );
  });

  it('BUDGET-015: checks each member against the lowest group spending cap', () => {
    const input = createInput({
      schedule: {
        days: [
          {
            date: '2026-11-28',
            stops: [
              {
                placeId: 'place-001',
                startAt: '2026-11-28T08:00:00+07:00',
                endAt: '2026-11-28T09:30:00+07:00',
                selectedItems: [
                  {
                    itemId: 'item-001',
                    quantity: 1,
                    memberIds: ['user-a'],
                  },
                  {
                    itemId: 'item-002',
                    quantity: 1,
                    memberIds: ['user-b'],
                  },
                ],
              },
            ],
          },
        ],
      },
      members: [
        { memberId: 'user-a', spendingCapVnd: 500_000 },
        { memberId: 'user-b', spendingCapVnd: 1_000_000 },
      ],
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 400_000,
        },
        {
          placeId: 'place-001',
          itemId: 'item-002',
          unitPriceVnd: 700_000,
        },
      ],
      groupBudgetVnd: 1_200_000,
    });

    const result = calculateBudget(input);

    expect(result.lowestMemberSpendingCap).toBe(500_000);

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 400_000, withinCap: true },
      { memberId: 'user-b', amount: 700_000, withinCap: false },
    ]);

    expect(result.withinMemberCaps).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('BUDGET-016: charges every assigned member the full item cost, never a share', () => {
    const result = calculateBudget(createInput());

    // eval.mjs addCost: each member in `for` pays the whole price.
    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 100_000, withinCap: true },
      { memberId: 'user-b', amount: 0, withinCap: true },
      { memberId: 'user-c', amount: 100_000, withinCap: true },
    ]);
    // Corrected in M3-R5 (D-1): the group total is the sum of the per-member
    // charges, so two members on a 100,000 item spend 200,000 (eval.mjs:531).
    expect(result.groupTotal).toBe(200_000);
  });

  it('BUDGET-017: multiplies the full charge by quantity for each assigned member', () => {
    const input = createInput({
      schedule: {
        days: [
          {
            ...schedule.days[0],
            stops: [
              {
                ...schedule.days[0].stops[0],
                selectedItems: [
                  { itemId: 'item-001', quantity: 3, memberIds: ['user-a'] },
                ],
              },
            ],
          },
        ],
      },
    });

    const result = calculateBudget(input);

    expect(result.memberSpending).toContainEqual({
      memberId: 'user-a',
      amount: 300_000,
      withinCap: true,
    });
    expect(result.groupTotal).toBe(300_000);
  });

  it('BUDGET-018: a null cap means no personal cap, not a zero cap', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: null },
        { memberId: 'user-b', spendingCapVnd: null },
        { memberId: 'user-c', spendingCapVnd: null },
      ],
    });

    const result = calculateBudget(input);

    expect(result.lowestMemberSpendingCap).toBeNull();
    expect(result.withinMemberCaps).toBe(true);
    expect(result.passed).toBe(true);
  });

  it('BUDGET-019: a zero cap is a real cap and blocks any spending', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: 0 },
        { memberId: 'user-b', spendingCapVnd: 500_000 },
        { memberId: 'user-c', spendingCapVnd: 400_000 },
      ],
    });

    const result = calculateBudget(input);

    expect(result.lowestMemberSpendingCap).toBe(0);
    expect(result.withinMemberCaps).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('BUDGET-020: a null cap does not hide a positive cap of another member', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: null },
        { memberId: 'user-b', spendingCapVnd: 120_000 },
        { memberId: 'user-c', spendingCapVnd: null },
      ],
    });

    const result = calculateBudget(input);

    expect(result.lowestMemberSpendingCap).toBe(120_000);
  });

  it('BUDGET-021: mixed null, zero and positive caps keep the lowest real cap', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: null },
        { memberId: 'user-b', spendingCapVnd: 0 },
        { memberId: 'user-c', spendingCapVnd: 400_000 },
      ],
    });

    const result = calculateBudget(input);

    expect(result.lowestMemberSpendingCap).toBe(0);
  });

  it('BUDGET-022: the group total is enforced independently of a null cap', () => {
    const input = createInput({
      members: [
        { memberId: 'user-a', spendingCapVnd: null },
        { memberId: 'user-b', spendingCapVnd: null },
        { memberId: 'user-c', spendingCapVnd: null },
      ],
      groupBudgetVnd: 50_000,
    });

    const result = calculateBudget(input);

    expect(result.withinMemberCaps).toBe(true);
    expect(result.withinGroupBudget).toBe(false);
    expect(result.passed).toBe(false);
  });
});

/**
 * D-1 (M3-R4 audit): `groupTotal` must be the sum of what the members are
 * actually charged, not the sum of the item prices.
 *
 * `travel-eval/eval.mjs:485` charges the full item price to **each** member in
 * `for` (`addCost`), and `eval.mjs:531` compares the **sum of the per-member
 * spending** against the group total:
 *
 *     const sum = [...spent.values()].reduce((a, b) => a + b, 0);
 *     if (req.budget.kind === 'group' && sum > req.budget.total) { OVER_TOTAL }
 *
 * So one 60,000 VND item assigned to two members spends 120,000 VND of the
 * group budget. Adding the item price once under-reported the group spend and
 * let an over-budget plan read as passing.
 */
describe('calculateBudget group total (D-1)', () => {
  /** One stop, one item, priced 60,000 VND, assigned to `memberIds`. */
  function singleItem(memberIds: string[], quantity = 1): Schedule {
    return {
      days: [
        {
          date: '2026-11-28',
          stops: [
            {
              placeId: 'place-001',
              startAt: '2026-11-28T08:00:00+07:00',
              endAt: '2026-11-28T09:30:00+07:00',
              selectedItems: [{ itemId: 'item-001', quantity, memberIds }],
            },
          ],
        },
      ],
    };
  }

  /** The invariant the evaluator relies on: the total is the sum of the parts. */
  function expectTotalIsSumOfMembers(
    result: ReturnType<typeof calculateBudget>,
  ): void {
    const sum = result.memberSpending.reduce(
      (total, member) => total + member.amount,
      0,
    );

    expect(result.groupTotal).toBe(sum);
  }

  it('BUDGET-023: one item for one member charges the group once', () => {
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a']),
        members: [{ memberId: 'user-a', spendingCapVnd: null }],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
      }),
    );

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 60_000, withinCap: true },
    ]);
    expect(result.groupTotal).toBe(60_000);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-024: one item for two members charges the group twice', () => {
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a', 'user-b']),
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
      }),
    );

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 60_000, withinCap: true },
      { memberId: 'user-b', amount: 60_000, withinCap: true },
    ]);
    // The evaluator's reading: 60,000 + 60,000, never 60,000 once.
    expect(result.groupTotal).toBe(120_000);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-025: overlapping member sets are summed per member, never per item', () => {
    // user-a pays item-001 and item-002 (150,000); user-b pays item-002 only
    // (50,000). The group spends 200,000, which is the sum of the two members.
    const schedule: Schedule = {
      days: [
        {
          date: '2026-11-28',
          stops: [
            {
              placeId: 'place-001',
              startAt: '2026-11-28T08:00:00+07:00',
              endAt: '2026-11-28T09:30:00+07:00',
              selectedItems: [
                { itemId: 'item-001', quantity: 1, memberIds: ['user-a'] },
                {
                  itemId: 'item-002',
                  quantity: 1,
                  memberIds: ['user-a', 'user-b'],
                },
              ],
            },
          ],
        },
      ],
    };

    const result = calculateBudget(
      createInput({
        schedule,
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 100_000 },
          { placeId: 'place-001', itemId: 'item-002', unitPriceVnd: 50_000 },
        ],
      }),
    );

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 150_000, withinCap: true },
      { memberId: 'user-b', amount: 50_000, withinCap: true },
    ]);
    expect(result.groupTotal).toBe(200_000);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-026: quantity multiplies both the member charge and the group total', () => {
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a', 'user-b'], 3),
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
      }),
    );

    expect(result.memberSpending).toEqual([
      { memberId: 'user-a', amount: 180_000, withinCap: true },
      { memberId: 'user-b', amount: 180_000, withinCap: true },
    ]);
    expect(result.groupTotal).toBe(360_000);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-027: shared items can exhaust the group budget on their own', () => {
    // A single 60,000 item for three members spends 180,000, so a 100,000
    // group total is exceeded even though no single item costs that much.
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a', 'user-b', 'user-c']),
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
          { memberId: 'user-c', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
        groupBudgetVnd: 100_000,
      }),
    );

    expect(result.groupTotal).toBe(180_000);
    expect(result.withinGroupBudget).toBe(false);
    expect(result.passed).toBe(false);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-028: spending exactly the group budget still passes', () => {
    // The boundary the evaluator allows: sum === total is not over the total.
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a', 'user-b']),
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
        groupBudgetVnd: 120_000,
      }),
    );

    expect(result.groupTotal).toBe(120_000);
    expect(result.withinGroupBudget).toBe(true);
    expect(result.passed).toBe(true);
    expectTotalIsSumOfMembers(result);
  });

  it('BUDGET-029: the summed total propagates to withinGroupBudget and passed', () => {
    // Same spend as BUDGET-028, one VND short of the group total.
    const result = calculateBudget(
      createInput({
        schedule: singleItem(['user-a', 'user-b']),
        members: [
          { memberId: 'user-a', spendingCapVnd: null },
          { memberId: 'user-b', spendingCapVnd: null },
        ],
        pricedItems: [
          { placeId: 'place-001', itemId: 'item-001', unitPriceVnd: 60_000 },
        ],
        groupBudgetVnd: 119_999,
      }),
    );

    expect(result.groupTotal).toBe(120_000);
    expect(result.groupBudget).toBe(119_999);
    expect(result.withinGroupBudget).toBe(false);
    expect(result.passed).toBe(false);
    expectTotalIsSumOfMembers(result);
  });
});
