export type PlanStatus = 'draft' | 'published' | 'archived' | 'deleted';

/**
 * The planning mode a draft was made in.
 *
 * It mirrors the telemetry mode of the request that opened it, and exists on
 * the plan so Save can attribute the request without trusting the client.
 */
export type PlanMode = 'agent' | 'manual';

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
   * The one request id of the planning request this draft belongs to.
   *
   * It is minted once, when the request is opened, and copied onto the draft
   * at creation. Every edit keeps it, and Save reads it from here rather than
   * from the client, so the `request.opened` and `plan.saved` events of one
   * request can be paired. Absent for a draft created outside a measured
   * request (a test, a script, an older row).
   */
  requestId?: string | null;
  /**
   * The mode the request was made in, stored beside the request id.
   *
   * It is what Save attributes the measured request to, so a manual request is
   * never counted as an agent one. Absent when the draft has no request id.
   */
  mode?: PlanMode | null;
  /**
   * C2-A: nullable binding to the server-owned PlanningRun of a confirmed
   * shortlist workflow. Absent/null for all legacy and Manual-mode plans.
   * Immutable after creation; the H1 gate is not implemented in C2-A.
   */
  shortlistRunId?: string | null;
  /**
   * The trip context the plan was planned with, or null/absent when it has
   * none. Optional so a plan created before the context was stored, and every
   * caller that does not plan a trip window, stays valid: absent and null both
   * mean "no trip context", and Save then checks stops only.
   */
  trip?: PlanTripContext | null;
}
