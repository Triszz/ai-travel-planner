import type { Plan } from '../../domain/plan.js';
import type { PlanRepository } from '../plan.repository.js';
import { InMemoryStore } from './in-memory.store.js';

export class InMemoryPlanRepository implements PlanRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findById(planId: string): Promise<Plan | null> {
    const plan = this.store.plans.get(planId);

    return plan ? structuredClone(plan) : null;
  }

  async create(plan: Plan): Promise<Plan> {
    if (this.store.plans.has(plan.id)) {
      throw new Error(`Plan ID already exists: ${plan.id}`);
    }

    this.store.plans.set(plan.id, structuredClone(plan));

    return structuredClone(plan);
  }

  async update(plan: Plan): Promise<Plan> {
    if (!this.store.plans.has(plan.id)) {
      throw new Error(`Plan does not exist: ${plan.id}`);
    }

    this.store.plans.set(plan.id, structuredClone(plan));

    return structuredClone(plan);
  }
}
