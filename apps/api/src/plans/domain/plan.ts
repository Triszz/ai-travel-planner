export type PlanStatus = 'draft' | 'published' | 'archived' | 'deleted';

/**
 * The trip context a plan was planned with.
 *
 * It is the user's own planning intent (a date, a daily window, where the day
 * starts), stored so Save can validate the revision against the trip it was
 * made for instead of guessing one. It carries no identity, membership or
 * budget: those are re-read from the database at Save.
 */
export interface PlanTripContext {
  /** The requested trip date, `YYYY-MM-DD`. */
  readonly date: string;
  /** Clock time `HH:MM`, Vietnam local time. */
  readonly hoursFrom: string;
  /** Clock time `HH:MM`, after `hoursFrom`. */
  readonly hoursTo: string;
  /** The place id every day starts from. */
  readonly startingPoint: string;
}

export interface Plan {
  id: string;
  ownerId: string;
  groupId: string | null;
  currentRevisionId: string;
  currentRevisionNumber: number;
  status: PlanStatus;
  /**
   * The trip context the plan was planned with, or null/absent when it has
   * none. Optional so a plan created before the context was stored, and every
   * caller that does not plan a trip window, stays valid: absent and null both
   * mean "no trip context", and Save then checks stops only.
   */
  trip?: PlanTripContext | null;
}
