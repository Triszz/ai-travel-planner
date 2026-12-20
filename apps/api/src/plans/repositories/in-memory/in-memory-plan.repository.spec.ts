import { describe, expect, it } from 'vitest';

import type { Plan } from '../../domain/plan.js';
import { InMemoryPlanRepository } from './in-memory-plan.repository.js';
import { InMemoryStore } from './in-memory.store.js';

describe('InMemoryPlanRepository', () => {
  it('returns a plan when the plan ID exists', async () => {
    const store = new InMemoryStore();
    const repository = new InMemoryPlanRepository(store);

    const plan: Plan = {
      id: 'plan-001',
      ownerId: 'user-001',
      groupId: 'group-001',
      currentRevisionId: 'revision-001',
      currentRevisionNumber: 1,
      status: 'draft',
    };

    store.plans.set(plan.id, plan);

    await expect(repository.findById(plan.id)).resolves.toEqual(plan);
  });

  it('returns null when the plan ID does not exist', async () => {
    const store = new InMemoryStore();
    const repository = new InMemoryPlanRepository(store);

    await expect(repository.findById('unknown-plan')).resolves.toBeNull();
  });

  it('reads data from the shared InMemoryStore instance', async () => {
    const sharedStore = new InMemoryStore();

    const firstRepository = new InMemoryPlanRepository(sharedStore);
    const secondRepository = new InMemoryPlanRepository(sharedStore);

    const plan: Plan = {
      id: 'plan-002',
      ownerId: 'user-002',
      groupId: 'group-002',
      currentRevisionId: 'revision-002',
      currentRevisionNumber: 1,
      status: 'draft',
    };

    sharedStore.plans.set(plan.id, plan);

    await expect(firstRepository.findById(plan.id)).resolves.toEqual(plan);
    await expect(secondRepository.findById(plan.id)).resolves.toEqual(plan);
  });

  it('appends a revision only while the plan still points at the expected one', async () => {
    const store = new InMemoryStore();
    const repository = new InMemoryPlanRepository(store);

    const plan: Plan = {
      id: 'plan-003',
      ownerId: 'user-003',
      groupId: 'group-003',
      currentRevisionId: 'revision-003',
      currentRevisionNumber: 1,
      status: 'draft',
    };

    store.plans.set(plan.id, plan);

    const next = {
      id: 'revision-004',
      planId: plan.id,
      revisionNumber: 2,
      content: { days: [] },
      etag: '"revision-4"',
      createdAt: new Date(),
    };

    const won = await repository.appendRevisionIfCurrent(
      plan.id,
      'revision-003',
      next,
    );

    expect(won?.currentRevisionId).toBe('revision-004');
    expect(won?.currentRevisionNumber).toBe(2);

    // A second caller that read the same revision is now stale: it must not
    // overwrite the first edit, and must not leave a revision behind.
    const lost = await repository.appendRevisionIfCurrent(
      plan.id,
      'revision-003',
      { ...next, id: 'revision-005', etag: '"revision-5"' },
    );

    expect(lost).toBeNull();
    expect(store.revisions.has('revision-005')).toBe(false);
    expect(store.plans.get(plan.id)?.currentRevisionId).toBe('revision-004');
  });
});
