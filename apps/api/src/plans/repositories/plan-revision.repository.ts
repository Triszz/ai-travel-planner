import type { PlanRevision } from '../domain/plan-revision.js';

export interface PlanRevisionRepository {
  findById(revisionId: string): Promise<PlanRevision | null>;

  findByEtag(planId: string, etag: string): Promise<PlanRevision | null>;

  /** Inserts a new revision. The id must not exist yet. */
  create(revision: PlanRevision): Promise<PlanRevision>;
}
