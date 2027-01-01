export const PLANNING_RUN_REPOSITORY = Symbol('PLANNING_RUN_REPOSITORY');

/** A run the server started, as the ownership record keeps it. */
export interface RecordedPlanningRun {
  readonly runId: string;
  readonly ownerId: string;
  readonly groupId: string | null;
  readonly createdAt: Date;
}

/**
 * Who owns a run.
 *
 * A run id alone is not a capability: the telemetry stream carries no user id,
 * so without this record nothing could tell a reporter's own run from a
 * stranger's. Every question here takes the member as an argument and answers
 * about that member only, so there is no "find any run" method that could be
 * used to reach someone else's log.
 *
 * Recording is idempotent: the run id is the primary key, so a repeated call
 * for the same run is a no-op rather than a duplicate or an error.
 */
export interface PlanningRunRepository {
  /** Stores the run, or does nothing when it is already stored. */
  record(run: RecordedPlanningRun, client?: unknown): Promise<void>;

  /**
   * Whether `runId` exists and belongs to `ownerId`.
   *
   * Returns a boolean, never the run: a caller that does not own it learns
   * exactly as much as for a run that does not exist.
   */
  isOwnedBy(runId: string, ownerId: string): Promise<boolean>;
}
