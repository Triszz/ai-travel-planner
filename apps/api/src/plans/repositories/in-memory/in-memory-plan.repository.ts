import type { Plan } from '../../domain/plan.js';
import type { PlanRevision } from '../../domain/plan-revision.js';
import type { PlanRepository } from '../plan.repository.js';
import { InMemoryStore } from './in-memory.store.js';

export class InMemoryPlanRepository implements PlanRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findById(planId: string): Promise<Plan | null> {
    const plan = this.store.plans.get(planId);

    return plan ? structuredClone(plan) : null;
  }

  async findByRequestId(requestId: string): Promise<Plan | null> {
    for (const plan of this.store.plans.values()) {
      if (plan.requestId === requestId) {
        return structuredClone(plan);
      }
    }

    return null;
  }

  async createWithFirstRevision(
    plan: Plan,
    revision: PlanRevision,
  ): Promise<void> {
    if (this.store.plans.has(plan.id)) {
      throw new Error(`Plan ID already exists: ${plan.id}`);
    }

    if (this.store.revisions.has(revision.id)) {
      throw new Error(`Revision ID already exists: ${revision.id}`);
    }

    // Both rows or neither, matching the PostgreSQL transaction.
    // C2-A: shortlistRunId is immutable after creation, matching the bound path.
    const stored: Plan = {
      ...structuredClone(plan),
      shortlistRunId: plan.shortlistRunId ?? null,
    };
    this.store.plans.set(plan.id, stored);
    this.store.revisions.set(revision.id, structuredClone(revision));
  }

  async update(plan: Plan): Promise<Plan> {
    if (!this.store.plans.has(plan.id)) {
      throw new Error(`Plan does not exist: ${plan.id}`);
    }

    // C2-A: shortlistRunId is immutable after creation, matching the bound path.
    const stored: Plan = {
      ...structuredClone(plan),
      shortlistRunId: plan.shortlistRunId ?? null,
    };
    this.store.plans.set(plan.id, stored);

    return structuredClone(plan);
  }

  /**
   * The in-memory twin of the conditional update.
   *
   * JavaScript runs this synchronously up to the `await`, so the check and the
   * write cannot interleave with another caller: the same "exactly one wins"
   * guarantee the PostgreSQL transaction gives.
   */
  async appendRevisionIfCurrent(
    planId: string,
    expectedRevisionId: string,
    revision: PlanRevision,
  ): Promise<Plan | null> {
    const plan = this.store.plans.get(planId);

    if (plan === undefined || plan.currentRevisionId !== expectedRevisionId) {
      return null;
    }

    const updated: Plan = {
      ...plan,
      currentRevisionId: revision.id,
      currentRevisionNumber: revision.revisionNumber,
    };

    this.store.revisions.set(revision.id, structuredClone(revision));
    this.store.plans.set(planId, structuredClone(updated));

    return structuredClone(updated);
  }
}
