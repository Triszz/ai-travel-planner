import type { Plan } from '../domain/plan.js';

export interface PlanRepository {
  findById(planId: string): Promise<Plan | null>;

  /** Inserts a new plan. The id must not exist yet. */
  create(plan: Plan): Promise<Plan>;

  /** Replaces the stored plan with the same id. The plan must exist. */
  update(plan: Plan): Promise<Plan>;
}
