import type { PlanRevision } from '../../domain/plan-revision.js';
import type { PlanRevisionRepository } from '../plan-revision.repository.js';
import { InMemoryStore } from './in-memory.store.js';

export class InMemoryPlanRevisionRepository implements PlanRevisionRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findById(revisionId: string): Promise<PlanRevision | null> {
    const revision = this.store.revisions.get(revisionId);

    return revision ? structuredClone(revision) : null;
  }

  async findByEtag(planId: string, etag: string): Promise<PlanRevision | null> {
    for (const revision of this.store.revisions.values()) {
      if (revision.planId === planId && revision.etag === etag) {
        return structuredClone(revision);
      }
    }

    return null;
  }

  async create(revision: PlanRevision): Promise<PlanRevision> {
    if (this.store.revisions.has(revision.id)) {
      throw new Error(`Revision ID already exists: ${revision.id}`);
    }

    for (const existing of this.store.revisions.values()) {
      if (
        existing.planId === revision.planId &&
        existing.etag === revision.etag
      ) {
        throw new Error(
          `Revision ETag already exists for plan ${revision.planId}: ${revision.etag}`,
        );
      }
    }

    this.store.revisions.set(revision.id, structuredClone(revision));

    return structuredClone(revision);
  }
}
