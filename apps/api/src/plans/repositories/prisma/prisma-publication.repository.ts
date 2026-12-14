import type { Publication } from '../../domain/publication.js';
import type { JsonValue } from '../../domain/json-value.js';
import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type { PublicationRepository } from '../publication.repository.js';
import { PublicationAlreadyExistsError } from '../in-memory/publication-already-exists.error.js';

interface PublicationRow {
  id: string;
  planId: string;
  groupId: string;
  revisionId: string;
  publishedBy: string;
  snapshot: unknown;
  publishedAt: Date;
  responseBody: unknown;
}

/** Prisma's error code for a violated unique constraint. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION
  );
}

function toPublication(row: PublicationRow): Publication {
  return {
    id: row.id,
    planId: row.planId,
    groupId: row.groupId,
    revisionId: row.revisionId,
    publishedBy: row.publishedBy,
    snapshot: row.snapshot as JsonValue,
    publishedAt: row.publishedAt,
    responseBody: row.responseBody as JsonValue,
  };
}

/**
 * The PostgreSQL implementation of the publication repository.
 *
 * The `(planId, revisionId)` unique constraint is what makes "at most one
 * publication per plan revision" hold across processes and after an
 * idempotency record expires: a second insert of the same revision fails in
 * the database itself and is reported as `PublicationAlreadyExistsError`.
 */
export class PrismaPublicationRepository implements PublicationRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async findByPlanAndRevision(
    planId: string,
    revisionId: string,
  ): Promise<Publication | null> {
    const row = await this.clientSource().publication.findUnique({
      where: { planId_revisionId: { planId, revisionId } },
    });

    return row ? toPublication(row) : null;
  }

  async findByGroupId(groupId: string): Promise<Publication[]> {
    const rows = await this.clientSource().publication.findMany({
      where: { groupId },
      orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }],
    });

    return rows.map(toPublication);
  }

  async create(publication: Publication): Promise<Publication> {
    try {
      const row = await this.clientSource().publication.create({
        data: {
          id: publication.id,
          planId: publication.planId,
          groupId: publication.groupId,
          revisionId: publication.revisionId,
          publishedBy: publication.publishedBy,
          snapshot: publication.snapshot as never,
          publishedAt: publication.publishedAt,
          responseBody: publication.responseBody as never,
        },
      });

      return toPublication(row);
    } catch (error) {
      // A duplicate publication for one revision is a domain outcome, not an
      // infrastructure failure: report it the way the in-memory store does.
      if (isUniqueViolation(error)) {
        throw new PublicationAlreadyExistsError(
          publication.planId,
          publication.revisionId,
        );
      }

      throw error;
    }
  }
}
