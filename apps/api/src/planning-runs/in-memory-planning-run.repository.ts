import type {
  PlanningRunRepository,
  RecordedPlanningRun,
} from './planning-run.repository.js';

/**
 * Run ownership in memory, for the unit and HTTP harnesses.
 *
 * It keeps the same rule as the PostgreSQL one: a run is stored once under its
 * id, and ownership is answered only for the member who asks.
 */
export class InMemoryPlanningRunRepository implements PlanningRunRepository {
  private readonly runs = new Map<string, RecordedPlanningRun>();

  async record(run: RecordedPlanningRun, _client?: unknown): Promise<void> {
    // The first record wins, exactly as the primary key does in the database.
    if (!this.runs.has(run.runId)) {
      this.runs.set(run.runId, run);
    }
  }

  async isOwnedBy(runId: string, ownerId: string): Promise<boolean> {
    return this.runs.get(runId)?.ownerId === ownerId;
  }
}
