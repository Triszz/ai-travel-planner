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
    this.store.plans.set(plan.id, structuredClone(plan));
    this.store.revisions.set(revision.id, structuredClone(revision));
  }

  async update(plan: Plan): Promise<Plan> {
    if (!this.store.plans.has(plan.id)) {
      throw new Error(`Plan does not exist: ${plan.id}`);
    }

    this.store.plans.set(plan.id, structuredClone(plan));

    return structuredClone(plan);
  }
}
