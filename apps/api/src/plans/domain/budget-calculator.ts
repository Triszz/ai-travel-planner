import { effectiveCapVnd } from '../../groups/effective-cap.js';
import type { StoredMember } from '../../groups/group.js';
import type { Schedule } from './schedule.js';

export interface ActiveGroupMember {
  memberId: string;
  /** Integer VND, or null when the member has not set a cap. */
  spendingCapVnd: number | null;
}

export interface PricedScheduleItem {
  placeId: string;
  itemId: string;
  unitPriceVnd: number;
}

export interface BudgetInput {
  schedule: Schedule;
  members: ActiveGroupMember[];
  pricedItems: PricedScheduleItem[];
  /**
   * The group's total budget, or `null` when the request has no group (an
   * individual request). `null` is "no group budget to compare against", never
   * an invented limit: the group-budget rule simply does not apply.
   */
  groupBudgetVnd: number | null;
}

export interface MemberSpending {
  memberId: string;
  amount: number;
  withinCap: boolean;
}

export interface BudgetResult {
  currency: 'VND';
  groupTotal: number;
  /** The group budget, or `null` when the request has no group. */
  groupBudget: number | null;
  /** The lowest non-null cap among the members, or null when nobody has one. */
  lowestMemberSpendingCap: number | null;
  memberSpending: MemberSpending[];
  withinGroupBudget: boolean;
  withinMemberCaps: boolean;
  passed: boolean;
}

export class BudgetCalculationError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'BudgetCalculationError';
  }
}

function assertNonNegativeSafeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BudgetCalculationError(`invalid-${field}`);
  }
}

function getItemKey(placeId: string, itemId: string): string {
  return JSON.stringify([placeId, itemId]);
}

export function calculateBudget(input: BudgetInput): BudgetResult {
  if (input.groupBudgetVnd !== null) {
    assertNonNegativeSafeInteger(input.groupBudgetVnd, 'group-budget');
  }

  if (input.members.length === 0) {
    throw new BudgetCalculationError('no-active-members');
  }

  const memberIds = new Set<string>();

  for (const member of input.members) {
    if (!member.memberId || memberIds.has(member.memberId)) {
      throw new BudgetCalculationError('invalid-group-members');
    }

    if (member.spendingCapVnd !== null) {
      assertNonNegativeSafeInteger(
        member.spendingCapVnd,
        'member-spending-cap',
      );
    }

    memberIds.add(member.memberId);
  }

  // Price registration only: one price per `(placeId, itemId)`.
  //
  // The same item may legitimately be registered more than once, because the
  // schedule can name it in several entries (twice in a stop, or in two
  // stops). `eval.mjs:490-497` charges every entry, so the registration is
  // deduplicated while the charging below is not. Two entries that disagree
  // about the price are a data problem, never a reason to pick one silently.
  const prices = new Map<string, number>();

  for (const item of input.pricedItems) {
    assertNonNegativeSafeInteger(item.unitPriceVnd, 'item-price');

    const key = getItemKey(item.placeId, item.itemId);
    const registered = prices.get(key);

    if (registered !== undefined && registered !== item.unitPriceVnd) {
      throw new BudgetCalculationError('duplicate-item-price');
    }

    prices.set(key, item.unitPriceVnd);
  }

  const spending = new Map<string, number>();

  for (const member of input.members) {
    spending.set(member.memberId, 0);
  }

  let groupTotal = 0;

  for (const day of input.schedule.days) {
    for (const stop of day.stops) {
      for (const selectedItem of stop.selectedItems) {
        const key = getItemKey(stop.placeId, selectedItem.itemId);
        const unitPrice = prices.get(key);

        if (unitPrice === undefined) {
          throw new BudgetCalculationError('item-price-not-found');
        }

        const itemCost = unitPrice * selectedItem.quantity;

        if (!Number.isSafeInteger(itemCost)) {
          throw new BudgetCalculationError('item-cost-overflow');
        }

        const assignedMembers = [...selectedItem.memberIds].sort((a, b) =>
          a < b ? -1 : a > b ? 1 : 0,
        );

        if (new Set(assignedMembers).size !== assignedMembers.length) {
          throw new BudgetCalculationError('duplicate-assigned-member');
        }

        for (const memberId of assignedMembers) {
          if (!memberIds.has(memberId)) {
            throw new BudgetCalculationError('member-not-active');
          }
        }

        if (assignedMembers.length === 0) {
          throw new BudgetCalculationError('no-assigned-members');
        }

        // eval.mjs addCost: every member in `for` pays the whole item cost.
        // The price is never divided between them.
        for (const memberId of assignedMembers) {
          const updatedSpending = (spending.get(memberId) ?? 0) + itemCost;

          if (!Number.isSafeInteger(updatedSpending)) {
            throw new BudgetCalculationError('member-cost-overflow');
          }

          spending.set(memberId, updatedSpending);
        }

        // D-1 (M3-R4 audit): the group total is the sum of what the members are
        // charged, not the sum of the item prices. `eval.mjs:485` charges the
        // full price to each member in `for`, and `eval.mjs:531` compares
        // `sum` of the per-member spending against the group total
        // (`[...spent.values()].reduce(...)`). Adding `itemCost` once per item
        // under-reported a shared item by a factor of its member count and let
        // an over-budget plan read as passing.
        groupTotal += itemCost * assignedMembers.length;

        if (!Number.isSafeInteger(groupTotal)) {
          throw new BudgetCalculationError('group-cost-overflow');
        }
      }
    }
  }

  // One cap rule for the whole product: the M2 effective-cap contract.
  // null means nobody set a cap; 0 is a real cap.
  const lowestMemberSpendingCap = effectiveCapVnd(
    input.members.map((member): StoredMember => ({
      userId: member.memberId,
      role: 'member',
      status: 'active',
      spendingCapVnd: member.spendingCapVnd,
      joinedAt: new Date(0),
    })),
  );

  const memberSpending = input.members
    .map((member) => {
      const amount = spending.get(member.memberId) ?? 0;

      return {
        memberId: member.memberId,
        amount,
        withinCap:
          lowestMemberSpendingCap === null || amount <= lowestMemberSpendingCap,
      };
    })
    .sort((a, b) =>
      a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0,
    );

  const withinMemberCaps = memberSpending.every((member) => member.withinCap);

  // No group budget means the rule does not apply (an individual request),
  // so it can never report a pass it did not check as a failure either.
  const withinGroupBudget =
    input.groupBudgetVnd === null || groupTotal <= input.groupBudgetVnd;

  return {
    currency: 'VND',
    groupTotal,
    groupBudget: input.groupBudgetVnd,
    lowestMemberSpendingCap,
    memberSpending,
    withinGroupBudget,
    withinMemberCaps,
    passed: withinGroupBudget && withinMemberCaps,
  };
}
