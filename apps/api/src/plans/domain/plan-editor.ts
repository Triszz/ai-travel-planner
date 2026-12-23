/** One explicit read/edit grant, scoped to a single plan and one user. */
export interface PlanEditor {
  readonly planId: string;
  readonly userId: string;
  readonly createdAt: Date;
}

/** A grant as it exists at creation: the server supplies the time. */
export type NewPlanEditor = Omit<PlanEditor, 'createdAt'> & {
  readonly createdAt?: Date;
};
