import type { PlanRevision } from '../../domain/plan-revision.js';
import type { JsonValue } from '../../domain/json-value.js';
import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type { PlanRevisionRepository } from '../plan-revision.repository.js';

interface RevisionRow {
  id: string;
  planId: string;
  revisionNumber: number;
  content: unknown;
  etag: string;
  createdAt: Date;
}

function toRevision(row: RevisionRow): PlanRevision {
  return {
    id: row.id,
    planId: row.planId,
    revisionNumber: row.revisionNumber,
    content: row.content as JsonValue,
    etag: row.etag,
    createdAt: row.createdAt,
  };
}

/**
 * The PostgreSQL implementation of the plan revision repository.
 *
 * A revision is written once and never updated: editing a plan inserts a new
 * revision, so an earlier revision (and every publication made from it) stays
 * intact. The `(planId, etag)` and `(planId, revisionNumber)` unique
 * constraints are the database's own guard against a duplicated revision.
 */
export class PrismaPlanRevisionRepository implements PlanRevisionRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async findById(revisionId: string): Promise<PlanRevision | null> {
    const row = await this.clientSource().planRevision.findUnique({
      where: { id: revisionId },
    });

    return row ? toRevision(row) : null;
  }

  async findByEtag(planId: string, etag: string): Promise<PlanRevision | null> {
    const row = await this.clientSource().planRevision.findUnique({
      where: { planId_etag: { planId, etag } },
    });

    return row ? toRevision(row) : null;
  }

  async create(revision: PlanRevision): Promise<PlanRevision> {
    const row = await this.clientSource().planRevision.create({
      data: {
        id: revision.id,
        planId: revision.planId,
        revisionNumber: revision.revisionNumber,
        content: revision.content as never,
        etag: revision.etag,
        createdAt: revision.createdAt,
      },
    });

    return toRevision(row);
  }
}
