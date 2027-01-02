import { calculateBudget } from './budget-calculator.js';
import type { BudgetDataProvider } from './budget-data-provider.js';
import { InvalidScheduleError, parseSchedule } from './schedule.js';
import {
  checkScheduleRules,
  parseClockTime,
  vietnamDateOf,
} from './schedule-rules.js';
import type { TripContext } from './schedule-rules.js';
import type {
  PlanRuleSources,
  PlanValidator,
  ProviderRuleSources,
  PlanValidationOutput,
  ValidationContext,
} from './plan-validator.js';
import type { ValidationViolation, WeatherCheck } from './validation-result.js';
import type { Schedule } from './schedule.js';
import {
  outOfRangeWarnings,
  WeatherProviderError,
} from '../../weather/forecast.js';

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
    private readonly ruleSources: PlanRuleSources | ProviderRuleSources,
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
          warnings: [],
          weather: null,
        },
        budget: null,
      };
    }

    const violations: ValidationViolation[] = [];
    const dates = datesOf(schedule);
    const warnings = outOfRangeWarnings(context.asOf, dates);
    const { sources, weather } = await this.resolveWeather(context.asOf, dates);

    // V1, V2, V3, V5.
    violations.push(
      ...(await checkScheduleRules(
        schedule,
        sources,
        context.asOf,
        tripContextOf(context),
      )),
    );

    // An unpriceable plan is not a valid plan: when a place or an item is not
    // trusted data, the budget calculator has no price to use and would throw.
    // Reporting the existence violation is the honest answer, and it keeps
    // Save at 422 instead of a 500. A stop refused as `SCHEDULE_INVALID` never
    // had its place and items looked up, so it is not priced either.
    if (
      violations.some(
        (violation) =>
          violation.code === 'SCHEDULE_INVALID' ||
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
          warnings,
          weather,
        },
        budget: null,
      };
    }

    const budgetInput = await this.budgetDataProvider.loadBudgetInput(
      schedule,
      context,
    );

    // A member can leave after the plan was made. Nobody can be charged for
    // their items, so there is no cost to compare: name the rule and stop.
    const inactive = inactiveMemberViolations(
      schedule,
      new Set(budgetInput.members.map((member) => member.memberId)),
    );

    if (inactive.length > 0) {
      return {
        scheduleStatus: 'invalid',
        validation: {
          status: 'failed',
          validatedRevision: context.revisionNumber,
          validatedAt: new Date(),
          violations: [...violations, ...inactive],
          warnings,
          weather,
        },
        budget: null,
      };
    }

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
        warnings,
        weather,
      },
      budget,
    };
  }

  /**
   * Asks the provider once for the plan's dates, bypassing the cache: a Save
   * never relies on the forecast that was used when the plan was made.
   *
   * A provider failure only throws when an outdoor stop needs the answer, so
   * an outage does not block a plan the rain rule never looks at.
   */
  private async resolveWeather(
    asOf: string,
    dates: readonly string[],
  ): Promise<{ sources: PlanRuleSources; weather: WeatherCheck | null }> {
    if (!('weather' in this.ruleSources)) {
      return { sources: this.ruleSources, weather: null };
    }

    const { weather: provider, ...rest } = this.ruleSources;
    const days = await Promise.all(
      dates.map((date) => provider.day({ asOf, date, fresh: true })),
    );
    const byDate = new Map(days.map((day) => [day.date, day]));

    return {
      sources: {
        ...rest,
        rainAt: async (date, hour) => {
          const day = byDate.get(date);

          if (day?.outcome === 'PROVIDER_ERROR') {
            throw new WeatherProviderError(date);
          }

          return day?.outcome === 'AVAILABLE' ? (day.rain[hour] ?? null) : null;
        },
      },
      weather: {
        asOf,
        evaluatedAt: new Date().toISOString(),
        source: provider.source,
        days: days.map(({ date, outcome }) => ({ date, outcome })),
      },
    };
  }
}

/** One violation per item assigned to someone outside the active members. */
function inactiveMemberViolations(
  schedule: Schedule,
  active: ReadonlySet<string>,
): ValidationViolation[] {
  return schedule.days.flatMap((day, dayIndex) =>
    day.stops.flatMap((stop, stopIndex) =>
      stop.selectedItems.flatMap((item, itemIndex) =>
        item.memberIds.every((memberId) => active.has(memberId))
          ? []
          : [
              {
                code: 'MEMBER_NOT_ACTIVE' as const,
                path: `days[${dayIndex}].stops[${stopIndex}].selectedItems[${itemIndex}].memberIds`,
                message:
                  'The item is assigned to someone who is not an active member of the group.',
              },
            ],
      ),
    ),
  );
}

/** Every Vietnam date a stop touches; an overnight stop touches two. */
function datesOf(schedule: Schedule): string[] {
  const dates = new Set<string>();

  for (const stop of schedule.days.flatMap((day) => day.stops)) {
    const start = vietnamDateOf(stop.startAt);
    // A stop ending exactly at midnight does not touch the next day.
    const end = vietnamDateOf(
      new Date(Date.parse(stop.endAt) - 1).toISOString(),
    );

    for (
      let date = start;
      date !== null && end !== null && date <= end;
      date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10)
    ) {
      dates.add(date);
    }
  }

  return [...dates].sort();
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
    ...(context.tripDate === undefined ? {} : { date: context.tripDate }),
  };
}
