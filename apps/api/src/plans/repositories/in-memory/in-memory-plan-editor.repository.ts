import type { NewPlanEditor, PlanEditor } from '../../domain/plan-editor.js';
import type { PlanEditorRepository } from '../plan-editor.repository.js';
import { InMemoryStore } from './in-memory.store.js';

const key = (planId: string, userId: string): string =>
  JSON.stringify([planId, userId]);

export class InMemoryPlanEditorRepository implements PlanEditorRepository {
  constructor(private readonly store: InMemoryStore) {}

  async create(editor: NewPlanEditor): Promise<PlanEditor | null> {
    const grantKey = key(editor.planId, editor.userId);
    const existing = this.store.planEditors.get(grantKey);

    if (existing) {
      return structuredClone(existing);
    }

    if (!this.store.plans.has(editor.planId)) {
      return null;
    }

    const stored: PlanEditor = {
      planId: editor.planId,
      userId: editor.userId,
      createdAt: editor.createdAt ?? new Date(),
    };

    this.store.planEditors.set(grantKey, structuredClone(stored));

    return structuredClone(stored);
  }

  async findByPlanAndUser(
    planId: string,
    userId: string,
  ): Promise<PlanEditor | null> {
    const stored = this.store.planEditors.get(key(planId, userId));

    return stored ? structuredClone(stored) : null;
  }

  async findByPlanId(planId: string): Promise<PlanEditor[]> {
    return [...this.store.planEditors.values()]
      .filter((editor) => editor.planId === planId)
      .sort((left, right) => {
        const byTime = left.createdAt.getTime() - right.createdAt.getTime();

        return byTime === 0 ? left.userId.localeCompare(right.userId) : byTime;
      })
      .map((editor) => structuredClone(editor));
  }

  async delete(planId: string, userId: string): Promise<boolean> {
    return this.store.planEditors.delete(key(planId, userId));
  }
}
