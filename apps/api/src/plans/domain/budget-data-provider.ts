import type { BudgetInput } from './budget-calculator.js';
import type { Schedule } from './schedule.js';
import type { ValidationContext } from './plan-validator.js';

export type BudgetData = Omit<BudgetInput, 'schedule'>;

/** Which revision is priced. Cost does not depend on the forecast date. */
export type BudgetContext = Pick<
  ValidationContext,
  'planId' | 'revisionId' | 'revisionNumber'
>;

export interface BudgetDataProvider {
  loadBudgetInput(
    schedule: Schedule,
    context: BudgetContext,
  ): Promise<BudgetData>;
}
