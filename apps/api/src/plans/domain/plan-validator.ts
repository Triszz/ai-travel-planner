import type { BudgetResult } from './budget-calculator.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import type { ValidationResult } from './validation-result.js';

export interface ValidationContext {
  planId: string;
  revisionId: string;
  revisionNumber: number;
  /**
   * Where the day starts, when the caller knows it.
   *
   * The evaluator checks the first leg of each day from
   * `req.startingPoint` at the requested hours start (`eval.mjs:504-516`).
   * A saved plan revision stores stops only, so Save passes nothing and the
   * first leg is not claimed to be checked; `validate_plan` has the request
   * context and passes both fields.
   */
  startingPoint?: string;
  /** The requested hours start (`HH:MM`), used with `startingPoint`. */
  hoursFrom?: string;
  /**
   * The requested hours end (`HH:MM`), used with `hoursFrom` for the
   * requested-window rule. Save passes it only from the plan's persisted
   * trip context, never from the request body.
   */
  hoursTo?: string;
  /**
   * The anchor of the 7-day forecast window, when the request date is known.
   *
   * A saved plan revision carries stops only, so Save falls back to the plan's
   * own first day. When the plan was created from a planning run, the requested
   * trip date is persisted with it and is the honest anchor: the forecast the
   * user's request was judged against is the one that covers that date.
   */
  asOf?: string;
}

/**
 * The trusted data the M6 rules (V1, V2, V3, V5) need.
 *
 * Every lookup answers "I do not know" explicitly (`null`) instead of a
 * permissive default: an unknown place, an unknown route or an unknown rain
 * value is a validation problem, never a silent pass.
 *
 * The sources are injected, so Save runs against the application's real
 * repositories and reference data, while a test controls them exactly.
 */
export interface PlanRuleSources {
  /** The place and its menu items, or null when the id is not trusted data. */
  findPlace(placeId: string): Promise<PlaceWithMenu | null>;
  /** Motorbike minutes from `from` to `to`, or null when no route is known. */
  travelMinutes(from: string, to: string): Promise<number | null>;
  /** Rain chance (0-100) for a date/hour, or null when no data is known. */
  rainAt(date: string, hour: number): Promise<number | null>;
}

export type PlanValidationOutput =
  | {
      scheduleStatus: 'invalid';
      validation: ValidationResult;
      budget: null;
    }
  | {
      scheduleStatus: 'valid';
      validation: ValidationResult;
      budget: BudgetResult;
    };

export interface PlanValidator {
  validate(
    content: unknown,
    context: ValidationContext,
  ): Promise<PlanValidationOutput>;
}
