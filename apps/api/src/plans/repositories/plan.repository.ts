import { WorkerFenceError } from '../../candidate-workflow/persistence.types.js';
import type { Plan } from '../domain/plan.js';
import type { PlanRevision } from '../domain/plan-revision.js';

export class ShortlistBindingError extends Error {
  constructor(readonly reason: 'not-found' | 'not-confirmed') {
    super(`Shortlist binding ${reason}`);
    this.name = 'ShortlistBindingError';
  }
}

/**
 * The Stage 2 attempt that is creating a plan from its own shortlist.
 *
 * Only server code can pass one: the ordinary gate accepts `CONFIRMED` alone,
 * while this one requires the shortlist to be generating exactly this attempt.
 */
export interface ScheduleGeneration {
  readonly attempt: number;
  /** Runs in the plan's own transaction; a throw rolls the plan back. */
  readonly commit: (planId: string, client: unknown) => Promise<void>;
}

/** Throws unless a plan may be bound to this confirmed shortlist now. */
export function assertShortlistBinding(
  plan: Plan,
  shortlist:
    | {
        readonly ownerId: string;
        readonly groupId: string | null;
        readonly status: string;
        readonly attempt: number;
        readonly confirmedBy: string | null;
        readonly confirmedAt: Date | null;
      }
    | undefined,
  generation?: ScheduleGeneration,
): void {
  if (
    shortlist === undefined ||
    shortlist.ownerId !== plan.ownerId ||
    shortlist.groupId !== plan.groupId
  ) {
    throw new ShortlistBindingError('not-found');
  }

  if (
    shortlist.confirmedBy !== plan.ownerId ||
    shortlist.confirmedAt === null ||
    (generation === undefined && shortlist.status !== 'CONFIRMED')
  ) {
    throw new ShortlistBindingError('not-confirmed');
  }

  if (
    generation !== undefined &&
    (shortlist.status !== 'SCHEDULE_GENERATING' ||
      shortlist.attempt !== generation.attempt)
  ) {
    throw new WorkerFenceError('Schedule attempt is no longer current');
  }
}

export interface PlanRepository {
  findById(planId: string): Promise<Plan | null>;

  /**
   * The plan created for this planning request, or null.
   *
   * `requestId` is unique in the database, so this answers "has this request
   * already been used" under concurrency as well as in the ordinary case.
   */
  findByRequestId(requestId: string): Promise<Plan | null>;

  /**
   * Inserts a new plan together with its first revision, atomically.
   *
   * A revision belongs to a plan (a foreign key in PostgreSQL), and the plan
   * points back at its current revision, so neither row can be written alone
   * first. One call writes both or neither.
   */
  createWithFirstRevision(
    plan: Plan,
    revision: PlanRevision,
    generation?: ScheduleGeneration,
  ): Promise<void>;

  /** Replaces the stored plan with the same id. The plan must exist. */
  update(plan: Plan): Promise<Plan>;

  /**
   * Appends `revision` and points the plan at it, but only if the plan still
   * points at `expectedRevisionId`.
   *
   * A read-then-write ("is the ETag still current? then replace it") is not
   * atomic: two edits that both read revision 3 can both decide they are
   * current, and the second silently overwrites the first. The conditional
   * update moves that decision into one statement, so exactly one of them
   * wins. Returns the updated plan, or null when another edit won the race
   * (in which case nothing was written).
   */
  appendRevisionIfCurrent(
    planId: string,
    expectedRevisionId: string,
    revision: PlanRevision,
  ): Promise<Plan | null>;
}
