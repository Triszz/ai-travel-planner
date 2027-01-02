import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { DbClient } from '../candidate-workflow/repositories/prisma/prisma-mappers.js';
import type {
  PlanningRunRepository,
  RecordedPlanningRun,
} from './planning-run.repository.js';

/** Prisma's code for a unique constraint violation. */
const UNIQUE_VIOLATION = 'P2002';

/**
 * Run ownership in PostgreSQL.
 *
 * `record` is a create that tolerates the one row already existing: the run id
 * is the primary key, so a repeat is a no-op. `isOwnedBy` counts rows matching
 * both the run and the member, so another member's run is indistinguishable
 * from a run that was never recorded.
 */
export class PrismaPlanningRunRepository implements PlanningRunRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  /**
   * When `client` is supplied (B3a creation transaction), the insert runs on
   * that exact transaction client so a failed guarded bind rolls it back.
   */
  async record(run: RecordedPlanningRun, client?: unknown): Promise<void> {
    const db =
      client === undefined ? this.clientSource() : (client as DbClient);
    try {
      await db.planningRun.create({
        data: {
          id: run.runId,
          ownerId: run.ownerId,
          groupId: run.groupId,
          createdAt: run.createdAt,
        },
      });
    } catch (error) {
      // Already recorded: the first record is the fact, not this one.
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === UNIQUE_VIOLATION
      ) {
        return;
      }

      throw error;
    }
  }

  async isOwnedBy(runId: string, ownerId: string): Promise<boolean> {
    const count = await this.clientSource().planningRun.count({
      where: { id: runId, ownerId },
    });

    return count > 0;
  }
}
