import type { PlanMode } from './plan.js';

/**
 * One planning request the server minted, and the mode it was opened in.
 *
 * It is the server's own record of an identity it created, written when
 * `POST /request-lifecycle/opened` answers. Draft creation checks a submitted
 * request id against this row, so the mode of a plan comes from what the
 * server recorded, never from the body a caller sent.
 *
 * It carries no expiry: the rows are the audit trail of the measured
 * experiment, and deleting them would delete the evidence the durations are
 * computed from.
 */
export interface PlanningRequest {
  readonly requestId: string;
  /**
   * The mode recorded when it was opened, or null if the stored value is not
   * one of the two modes (a corrupted row). Null is never treated as valid.
   */
  readonly mode: PlanMode | null;
  /** The user who opened it: a request is only usable by its opener. */
  readonly ownerId: string;
  readonly createdAt: Date;
}
