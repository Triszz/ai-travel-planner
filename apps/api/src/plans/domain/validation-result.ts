import type { WeatherWarning } from '../../weather/forecast.js';
import type { WeatherOutcome } from '../../weather/weather-provider.js';

/**
 * The validator's violation vocabulary.
 *
 * Two families live here on purpose:
 *
 * - the M2 Save codes (`SCHEDULE_INVALID`, `BUDGET_EXCEEDED`,
 *   `GROUP_BUDGET_EXCEEDED`), kept unchanged so the Save contract and its
 *   tests stay compatible;
 * - the M6 rule codes (V1, V2, V3, V5), named after the evaluator's own rules
 *   (`travel-eval/eval.mjs`) so a plan refused by Save is refused with the
 *   same vocabulary the evaluation uses.
 */
export type ValidationViolationCode =
  | 'SCHEDULE_INVALID'
  | 'BUDGET_EXCEEDED'
  | 'GROUP_BUDGET_EXCEEDED'
  /** V4: an item is assigned to someone who is not an active member. */
  | 'MEMBER_NOT_ACTIVE'
  /** V1: the place is not in the trusted shared dataset. */
  | 'PLACE_NOT_FOUND'
  /** V1: the menu item does not exist at that place. */
  | 'ITEM_NOT_FOUND'
  /** V2: the stop does not fit one opening period of its weekday. */
  | 'CLOSED'
  /**
   * The stop lies outside the requested hours window persisted with the
   * plan (`OUTSIDE_REQUEST` in the evaluator/Agent vocabulary, `eval.mjs:458`).
   * Only judged when the plan carries a trip context with both hours.
   */
  | 'OUTSIDE_REQUEST'
  /**
   * V1/V2: the opening hours, ticket price or menu of the place is not usable.
   * The evaluator's own name for it (`eval.mjs:265-268`, `:466`).
   */
  | 'PLACE_NOT_CANDIDATE'
  /** V3: the gap is shorter than the motorbike time, or no route is known. */
  | 'TRAVEL_TIME'
  /** V5: an outdoor stop touching an hour with rain above 60%. */
  | 'RAIN'
  /** V5: the forecast cannot decide the rain of a required hour. */
  | 'WEATHER_DATA_MISSING';

export interface ValidationViolation {
  code: ValidationViolationCode;
  /**
   * Where the problem is: a schedule path for the M2 codes, or the stop it
   * concerns (`days[0].stops[1]`) for the M6 rule codes.
   */
  path: string;
  message: string;
}

/** Which forecast a validation judged, kept so a Save can be traced. */
export interface WeatherCheck {
  /** The Vietnam date of the validation: day 1 of the 7-day window. */
  asOf: string;
  evaluatedAt: string;
  source: string;
  days: { date: string; outcome: WeatherOutcome }[];
}

export interface ValidationResult {
  status: 'passed' | 'failed';
  validatedRevision: number;
  validatedAt: Date;
  violations: ValidationViolation[];
  /** Things the rules could not check. They do not fail the plan. */
  warnings: WeatherWarning[];
  /** `null` when no provider was asked (fixtures, or an unreadable schedule). */
  weather: WeatherCheck | null;
}
