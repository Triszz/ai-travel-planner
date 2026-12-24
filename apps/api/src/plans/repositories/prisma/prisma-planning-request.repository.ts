import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type { PlanMode } from '../../domain/plan.js';
import type { PlanningRequest } from '../../domain/planning-request.js';
import type {
  MintedPlanningRequest,
  PlanningRequestRepository,
} from '../planning-request.repository.js';

/**
 * The planning-request registry in PostgreSQL.
 *
 * The table is the only authority on whether a request id was minted and in
 * which mode, so a value that survives a restart is checked, not a value held
 * in a process's memory.
 */
export class PrismaPlanningRequestRepository implements PlanningRequestRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(request: MintedPlanningRequest): Promise<void> {
    await this.clientSource().planningRequest.create({
      data: {
        id: request.requestId,
        mode: request.mode,
        ownerId: request.ownerId,
        createdAt: request.createdAt,
      },
    });
  }

  async findById(requestId: string): Promise<PlanningRequest | null> {
    const row = await this.clientSource().planningRequest.findUnique({
      where: { id: requestId },
    });

    if (row === null) {
      return null;
    }

    return {
      requestId: row.id,
      // A stored value outside the two modes cannot be trusted as either, so
      // it reads as null and draft creation rejects it (the column is a plain
      // string, so this is a real possibility for a hand-edited row).
      mode:
        row.mode === 'agent' || row.mode === 'manual'
          ? (row.mode as PlanMode)
          : null,
      ownerId: row.ownerId,
      createdAt: row.createdAt,
    };
  }
}
