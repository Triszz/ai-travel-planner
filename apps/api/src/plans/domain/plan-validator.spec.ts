import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildTestOpeningHours } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import {
  BudgetCalculationError,
  type BudgetInput,
} from './budget-calculator.js';
import type { BudgetDataProvider } from './budget-data-provider.js';
import type { ValidationContext } from './plan-validator.js';
import { DefaultPlanValidator } from './plan-validator.impl.js';
import type { Schedule } from './schedule.js';

const validSchedule: Schedule = {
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
              memberIds: ['user-a', 'user-b'],
            },
          ],
        },
      ],
    },
  ],
};

const validBudgetInput: BudgetInput = {
  schedule: validSchedule,
  members: [
    { memberId: 'user-a', spendingCapVnd: 300_000 },
    { memberId: 'user-b', spendingCapVnd: 300_000 },
  ],
  pricedItems: [
    {
      placeId: 'place-001',
      itemId: 'item-001',
      unitPriceVnd: 50_000,
    },
  ],
  groupBudgetVnd: 500_000,
};

const context: ValidationContext = {
  planId: 'plan-001',
  revisionId: 'revision-001',
  revisionNumber: 12,
  asOf: '2026-11-28',
};

describe('DefaultPlanValidator', () => {
  const loadBudgetInput = vi.fn<BudgetDataProvider['loadBudgetInput']>();

  // The rule sources answer "trusted placeholder data" for the M2 cases, which
  // are about the budget and the schedule shape. The M6 rules have their own
  // suite (`schedule-rules.spec.ts`) with controlled data.
  const validator = new DefaultPlanValidator(
    {
      loadBudgetInput,
    },
    {
      findPlace: async (placeId) => ({
        id: placeId,
        name: 'Test place',
        nameEn: null,
        category: 'museum',
        categoryVi: 'Bảo tàng',
        district: 'Quận 1',
        address: 'Test address',
        lat: 10.7,
        lon: 106.7,
        coordPrecision: 'poi',
        description: 'Test place',
        indoorOutdoor: 'indoor',
        ticketPriceVnd: 0,
        priceLevel: 1,
        typicalDurationMin: 60,
        // Open all day: this suite is about the budget and the schedule
        // shape, and a place with no hours is now refused by V2.
        openingHours: buildTestOpeningHours({
          mon: [{ startMinute: 0, endMinute: 1440 }],
          tue: [{ startMinute: 0, endMinute: 1440 }],
          wed: [{ startMinute: 0, endMinute: 1440 }],
          thu: [{ startMinute: 0, endMinute: 1440 }],
          fri: [{ startMinute: 0, endMinute: 1440 }],
          sat: [{ startMinute: 0, endMinute: 1440 }],
          sun: [{ startMinute: 0, endMinute: 1440 }],
        }),
        openingHoursNote: null,
        interests: [],
        sources: [],
        menuItems: [
          {
            itemId: 'item-001',
            placeId,
            name: 'Test item',
            kind: 'ticket',
            priceVnd: 100_000,
          },
        ],
      }),
      travelMinutes: async () => 10,
      rainAt: async () => 0,
    },
  );

  beforeEach(() => {
    loadBudgetInput.mockReset();

    loadBudgetInput.mockResolvedValue({
      members: [
        {
          memberId: 'user-a',
          spendingCapVnd: 1_000_000,
        },
        {
          memberId: 'user-b',
          spendingCapVnd: 1_000_000,
        },
      ],
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 100_000,
        },
      ],
      groupBudgetVnd: 2_000_000,
    });
  });

  it('VAL-001: passes a valid schedule and budget', async () => {
    const result = await validator.validate(validSchedule, context);

    expect(result.validation.status).toBe('passed');
    expect(result.validation.validatedRevision).toBe(12);
    expect(result.validation.violations).toEqual([]);
    expect(result.validation.validatedAt).toBeInstanceOf(Date);
    expect(loadBudgetInput).toHaveBeenCalledWith(validSchedule, context);
    expect(result.scheduleStatus).toBe('valid');
    expect(result.budget).not.toBeNull();
  });

  it('VAL-002: rejects an invalid schedule', async () => {
    const result = await validator.validate({ days: [] }, context);

    expect(result.validation.status).toBe('failed');
    expect(result.validation.violations).toEqual([
      expect.objectContaining({
        code: 'SCHEDULE_INVALID',
      }),
    ]);
    expect(loadBudgetInput).not.toHaveBeenCalled();
    expect(result.scheduleStatus).toBe('invalid');
    expect(result.budget).toBeNull();
  });

  it('VAL-003: rejects a group budget exceeding its limit', async () => {
    loadBudgetInput.mockResolvedValue({
      ...validBudgetInput,
      groupBudgetVnd: 50_000,
    });

    const result = await validator.validate(validSchedule, context);

    expect(result.validation.status).toBe('failed');
    expect(result.validation.violations).toContainEqual(
      expect.objectContaining({
        code: 'GROUP_BUDGET_EXCEEDED',
        path: 'cost.groupTotal',
        message: 'The group total exceeds the configured group budget.',
      }),
    );
    expect(result.scheduleStatus).toBe('valid');
    expect(result.budget).not.toBeNull();
  });

  it('VAL-004: rejects member spending exceeding the applicable cap', async () => {
    loadBudgetInput.mockResolvedValue({
      ...validBudgetInput,
      members: [
        { memberId: 'user-a', spendingCapVnd: 300_000 },
        { memberId: 'user-b', spendingCapVnd: 500_000 },
      ],
      pricedItems: [
        {
          placeId: 'place-001',
          itemId: 'item-001',
          unitPriceVnd: 800_000,
        },
      ],
      groupBudgetVnd: 2_000_000,
    });

    const result = await validator.validate(validSchedule, context);

    expect(result.validation.status).toBe('failed');
    expect(result.validation.violations).toContainEqual(
      expect.objectContaining({
        code: 'BUDGET_EXCEEDED',
        path: 'budget.memberSpending',
      }),
    );
    expect(result.budget?.withinMemberCaps).toBe(false);
    // Corrected in M3-R5 (D-1): two members pay the full 1,600,000 each, so
    // the group spends 3,200,000. The group budget above is 2,000,000 and is
    // therefore also exceeded; this test is about the member cap, and both
    // flags now report the same corrected sum (eval.mjs:531).
    expect(result.budget?.groupTotal).toBe(3_200_000);
    expect(
      result.budget?.memberSpending.reduce(
        (total, member) => total + member.amount,
        0,
      ),
    ).toBe(result.budget?.groupTotal);
  });

  it('VAL-005: propagates provider failures', async () => {
    const providerError = new Error('Budget data unavailable');
    loadBudgetInput.mockRejectedValue(providerError);

    await expect(validator.validate(validSchedule, context)).rejects.toBe(
      providerError,
    );
  });

  it('VAL-006: binds the result to the supplied revision number', async () => {
    const result = await validator.validate(validSchedule, {
      ...context,
      revisionNumber: 27,
    });

    expect(result.validation.validatedRevision).toBe(27);
    expect(result.scheduleStatus).toBe('valid');
    expect(result.budget).not.toBeNull();
  });

  //   it('VAL-007: accepts a valid schedule without selected items', async () => {
  //     const scheduleWithoutItems: Schedule = {
  //       days: [
  //         {
  //           date: '2026-11-28',
  //           stops: [
  //             {
  //               ...validSchedule.days[0].stops[0],
  //               selectedItems: [],
  //             },
  //           ],
  //         },
  //       ],
  //     };

  //     loadBudgetInput.mockResolvedValue({
  //       ...validBudgetInput,
  //       schedule: scheduleWithoutItems,
  //     });

  //     const result = await validator.validate(scheduleWithoutItems, context);

  //     expect(result.status).toBe('passed');
  //     expect(result.violations).toEqual([]);
  //   });

  it('VAL-008: propagates invalid budget data instead of passing', async () => {
    loadBudgetInput.mockResolvedValue({
      ...validBudgetInput,
      groupBudgetVnd: -1,
    });

    await expect(
      validator.validate(validSchedule, context),
    ).rejects.toBeInstanceOf(BudgetCalculationError);
  });

  it('VAL-009: names the item assigned to someone who is no longer active', async () => {
    loadBudgetInput.mockResolvedValue({
      ...validBudgetInput,
      members: [{ memberId: 'user-a', spendingCapVnd: 300_000 }],
    });

    const result = await validator.validate(validSchedule, context);

    expect(result.validation.status).toBe('failed');
    expect(result.validation.violations).toEqual([
      expect.objectContaining({
        code: 'MEMBER_NOT_ACTIVE',
        path: 'days[0].stops[0].selectedItems[0].memberIds',
      }),
    ]);
    // The message is returned to the client, so it carries no user id.
    expect(result.validation.violations[0]!.message).not.toContain('user-b');
    expect(result.budget).toBeNull();
  });
});
