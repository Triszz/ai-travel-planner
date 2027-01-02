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

  it('rejects an unconfirmed shortlist binding', async () => {
    const store = new InMemoryStore();
    const repository = new InMemoryPlanRepository(store);
    store.candidateShortlists.set('run-001', {
      id: 'shortlist-001',
      runId: 'run-001',
      ownerId: 'user-001',
      groupId: 'group-001',
      status: 'READY',
      stage: null,
      attempt: 1,
      version: 1,
      confirmedAt: null,
      confirmedBy: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const plan: Plan = {
      id: 'plan-bound-001',
      ownerId: 'user-001',
      groupId: 'group-001',
      currentRevisionId: 'revision-bound-001',
      currentRevisionNumber: 1,
      status: 'draft',
      shortlistRunId: 'run-001',
    };
    const revision = {
      id: 'revision-bound-001',
      planId: plan.id,
      revisionNumber: 1,
      content: { days: [] },
      etag: '"revision-bound-001"',
      createdAt: new Date(),
    };

    await expect(
      repository.createWithFirstRevision(plan, revision),
    ).rejects.toMatchObject({
      name: 'ShortlistBindingError',
      reason: 'not-confirmed',
    });
    expect(store.plans.has(plan.id)).toBe(false);
  });

  it('rejects a CONFIRMED shortlist with forged confirmedBy or null confirmedAt', async () => {
    const cases = [
      {
        runId: 'forged-confirmer',
        confirmedBy: 'attacker-user',
        confirmedAt: new Date(),
      },
      {
        runId: 'missing-confirmed-at',
        confirmedBy: 'user-001',
        confirmedAt: null,
      },
    ];

    for (const candidate of cases) {
      const store = new InMemoryStore();
      const repository = new InMemoryPlanRepository(store);
      store.candidateShortlists.set(candidate.runId, {
        id: `shortlist-${candidate.runId}`,
        runId: candidate.runId,
        ownerId: 'user-001',
        groupId: 'group-001',
        status: 'CONFIRMED',
        stage: null,
        attempt: 1,
        version: 2,
        confirmedAt: candidate.confirmedAt,
        confirmedBy: candidate.confirmedBy,
        expiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const plan: Plan = {
        id: `plan-${candidate.runId}`,
        ownerId: 'user-001',
        groupId: 'group-001',
        currentRevisionId: `revision-${candidate.runId}`,
        currentRevisionNumber: 1,
        status: 'draft',
        shortlistRunId: candidate.runId,
      };
      const revision = {
        id: `revision-${candidate.runId}`,
        planId: plan.id,
        revisionNumber: 1,
        content: { days: [] },
        etag: `"revision-${candidate.runId}"`,
        createdAt: new Date(),
      };

      await expect(
        repository.createWithFirstRevision(plan, revision),
      ).rejects.toMatchObject({
        name: 'ShortlistBindingError',
        reason: 'not-confirmed',
      });
      expect(store.plans.has(plan.id)).toBe(false);
    }
  });

  it('rejects a missing, foreign-owner, or group-mismatched shortlist binding', async () => {
    const cases = [
      { runId: 'missing', ownerId: 'user-001', groupId: 'group-001' },
      { runId: 'foreign-owner', ownerId: 'user-002', groupId: 'group-001' },
      { runId: 'wrong-group', ownerId: 'user-001', groupId: 'group-002' },
    ];

    for (const candidate of cases) {
      const store = new InMemoryStore();
      const repository = new InMemoryPlanRepository(store);
      if (candidate.runId !== 'missing') {
        store.candidateShortlists.set(candidate.runId, {
          id: `shortlist-${candidate.runId}`,
          runId: candidate.runId,
          ownerId: candidate.ownerId,
          groupId: candidate.groupId,
          status: 'CONFIRMED',
          stage: null,
          attempt: 1,
          version: 2,
          confirmedAt: new Date(),
          confirmedBy: candidate.ownerId,
          expiresAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }

      const plan: Plan = {
        id: `plan-${candidate.runId}`,
        ownerId: 'user-001',
        groupId: 'group-001',
        currentRevisionId: `revision-${candidate.runId}`,
        currentRevisionNumber: 1,
        status: 'draft',
        shortlistRunId: candidate.runId,
      };
      const revision = {
        id: `revision-${candidate.runId}`,
        planId: plan.id,
        revisionNumber: 1,
        content: { days: [] },
        etag: `"revision-${candidate.runId}"`,
        createdAt: new Date(),
      };

      await expect(
        repository.createWithFirstRevision(plan, revision),
      ).rejects.toMatchObject({
        name: 'ShortlistBindingError',
        reason: 'not-found',
      });
    }
  });

  it('keeps shortlistRunId immutable when an update omits or changes it', async () => {
    const store = new InMemoryStore();
    const repository = new InMemoryPlanRepository(store);
    const original: Plan = {
      id: 'plan-immutable-001',
      ownerId: 'user-001',
      groupId: null,
      currentRevisionId: 'revision-immutable-001',
      currentRevisionNumber: 1,
      status: 'draft',
      shortlistRunId: 'run-immutable-001',
    };
    store.plans.set(original.id, original);

    await repository.update({ ...original, shortlistRunId: null });
    await repository.update({ ...original, shortlistRunId: 'run-forged-002' });

    await expect(repository.findById(original.id)).resolves.toMatchObject({
      shortlistRunId: original.shortlistRunId,
    });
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
