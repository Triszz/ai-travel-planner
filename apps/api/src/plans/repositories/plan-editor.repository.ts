import type { NewPlanEditor, PlanEditor } from '../domain/plan-editor.js';

/**
 * The explicit per-plan editor grants.
 *
 * Membership is read from the one group store on every request; a grant row
 * only records the owner's decision. Persistence sits behind this interface so
 * HTTP tests use the in-memory twin and the application uses PostgreSQL.
 */
export interface PlanEditorRepository {
  /** Records a grant. Returns the stored row, or null if a plan/user is gone. */
  create(editor: NewPlanEditor): Promise<PlanEditor | null>;

  /** The grant for this plan and user, or null when it does not exist. */
  findByPlanAndUser(planId: string, userId: string): Promise<PlanEditor | null>;

  /** Every grant of this plan, oldest first. */
  findByPlanId(planId: string): Promise<PlanEditor[]>;

  /** Removes a grant. Returns whether a row was removed. */
  delete(planId: string, userId: string): Promise<boolean>;
}
