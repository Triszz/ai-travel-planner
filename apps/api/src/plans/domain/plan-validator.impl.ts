import { calculateBudget } from './budget-calculator.js';
import type { BudgetDataProvider } from './budget-data-provider.js';
import { InvalidScheduleError, parseSchedule } from './schedule.js';
import { checkScheduleRules, parseClockTime } from './schedule-rules.js';
import type { TripContext } from './schedule-rules.js';
import type {
  PlanRuleSources,
  PlanValidator,
  PlanValidationOutput,
  ValidationContext,
} from './plan-validator.js';
import type { ValidationViolation } from './validation-result.js';
import type { Schedule } from './schedule.js';

/**
 * The backend plan validator.
 *
 * It is the single validator of the product: Save runs it on the exact
 * revision being published, and the agent's `validate_plan` tool is built on
 * the same rules. It covers the five M6 rules:
 *
 * - V1, V2, V3, V5 in `schedule-rules.ts` (place and item existence, opening
 *   hours, travel time, rain);
 * - V4 here, through `calculateBudget`, the M2 calculator that already mirrors
 *   `eval.mjs` (every member in `for` pays the full price, the group total is
 *   the sum of the member costs, the cap is the lowest in the group).
 *
 * A rule source that cannot answer is a violation, never a pass: a missing
 * route, an unknown place or an undecidable rain hour can never turn into a
 * permissive default.
 */
export class DefaultPlanValidator implements PlanValidator {
  constructor(
    private readonly budgetDataProvider: BudgetDataProvider,
    private readonly ruleSources: PlanRuleSources,
  ) {}

  async validate(
    content: unknown,
    context: ValidationContext,
  ): Promise<PlanValidationOutput> {
    let schedule: Schedule;

    try {
      schedule = parseSchedule(content);
    } catch (error) {
      if (!(error instanceof InvalidScheduleError)) {
        throw error;
      }

      return {
        scheduleStatus: 'invalid',
        validation: {
          status: 'failed',
          validatedRevision: context.revisionNumber,
          validatedAt: new Date(),
          violations: [
            {
              code: 'SCHEDULE_INVALID',
              path: error.issues[0]?.path ?? '',
              message: error.issues[0]?.message ?? 'Invalid schedule',
            },
          ],
        },
        budget: null,
      };
    }

    const violations: ValidationViolation[] = [];

    // V1, V2, V3, V5.
    violations.push(
      ...(await checkScheduleRules(
        schedule,
        this.ruleSources,
        context.asOf ?? earliestDate(schedule),
        tripContextOf(context),
      )),
    );

    // An unpriceable plan is not a valid plan: when a place or an item is not
    // trusted data, the budget calculator has no price to use and would throw.
    // Reporting the existence violation is the honest answer, and it keeps
    // Save at 422 instead of a 500.
    if (
      violations.some(
        (violation) =>
          violation.code === 'PLACE_NOT_FOUND' ||
          violation.code === 'ITEM_NOT_FOUND',
      )
    ) {
      return {
        scheduleStatus: 'invalid',
        validation: {
          status: 'failed',
          validatedRevision: context.revisionNumber,
          validatedAt: new Date(),
          violations,
        },
        budget: null,
      };
    }

    const budgetInput = await this.budgetDataProvider.loadBudgetInput(
      schedule,
      context,
    );

    const budget = calculateBudget({
      schedule,
      ...budgetInput,
    });

    // V4 - the group total.
    if (!budget.withinGroupBudget) {
      violations.push({
        code: 'GROUP_BUDGET_EXCEEDED',
        path: 'cost.groupTotal',
        message: 'The group total exceeds the configured group budget.',
      });
    }

    // V4 - each member against the lowest applicable cap.
    if (!budget.withinMemberCaps) {
      violations.push({
        code: 'BUDGET_EXCEEDED',
        path: 'budget.memberSpending',
        message: 'Member spending cap exceeded',
      });
    }

    return {
      scheduleStatus: 'valid',
      validation: {
        status: violations.length === 0 ? 'passed' : 'failed',
        validatedRevision: context.revisionNumber,
        validatedAt: new Date(),
        violations,
      },
      budget,
    };
  }
}

/**
 * The anchor of the 7-day forecast window: the first day of the plan.
 *
 * A saved plan carries no request date, and the rain rule only applies to a
 * stop inside the forecast window. Anchoring on the plan's own first day
 * means the rule judges the trip against the forecast that covers it, and a
 * stop outside the window is simply not a rain risk the data can speak about.
 * A plan created from a planning run persists the requested trip date, and
 * then `ValidationContext.asOf` is used instead (see `validate`).
 */
function earliestDate(schedule: Schedule): string {
  return schedule.days
    .map((day) => day.date)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))[0]!;
}

/**
 * The trip context of a validation, or `undefined` when the caller has none.
 *
 * Both a starting point and an hours start are needed to reproduce the
 * evaluator's first leg (`eval.mjs:504-516`). A starting point without the
 * hours start would silently assume midnight, so it is not used at all: an
 * unchecked leg is honest, a fabricated one is not.
 */
function tripContextOf(context: ValidationContext): TripContext | undefined {
  if (!context.startingPoint || !context.hoursFrom) {
    return undefined;
  }

  const fromMinute = parseClockTime(context.hoursFrom);

  if (fromMinute === null) {
    return undefined;
  }

  // The requested end is optional and independent: an unparsable end means
  // "no claimed window check", never an invented one. Save only ever passes
  // the persisted pair together, already validated at draft creation.
  const toMinute =
    context.hoursTo === undefined ? undefined : parseClockTime(context.hoursTo);

  return {
    startingPoint: context.startingPoint,
    fromMinute,
    ...(toMinute === null || toMinute === undefined ? {} : { toMinute }),
  };
}
