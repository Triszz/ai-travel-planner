import type { Plan } from '../domain/plan.js';
import type { PlanRevision } from '../domain/plan-revision.js';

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
  createWithFirstRevision(plan: Plan, revision: PlanRevision): Promise<void>;

  /** Replaces the stored plan with the same id. The plan must exist. */
  update(plan: Plan): Promise<Plan>;
}
