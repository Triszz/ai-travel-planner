import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { ACCESS_TOKEN_VERIFIER } from '../auth/access-token-verifier.js';
import { GROUP_STORE } from '../groups/group.store.js';
import { InMemoryGroupStore } from '../groups/in-memory-group.store.js';

import type { Plan } from './domain/plan.js';
import type { PlanRevision } from './domain/plan-revision.js';
import type { Publication } from './domain/publication.js';

import { PlansModule } from './plans.module.js';

import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import { InMemoryStore } from './repositories/in-memory/in-memory.store.js';
import { GroupStoreGroupMemberRepository } from './repositories/group-store.group-member.repository.js';
import { GroupStoreGroupRepository } from './repositories/group-store.group.repository.js';
import { InMemoryPlanRepository } from './repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPlanRevisionRepository } from './repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPublicationRepository } from './repositories/in-memory/in-memory-publication.repository.js';

import {
  GROUP_MEMBER_REPOSITORY,
  GROUP_REPOSITORY,
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from './repositories/repository.tokens.js';

describe('PlansModule dependency injection', () => {
  it('should inject all repositories with the same InMemoryStore instance', async () => {
    // The group store is the application's single group storage; here it is
    // the in-memory one so the module can be compiled without a database.
    const groupStore = new InMemoryGroupStore();

    const moduleRef = await Test.createTestingModule({
      imports: [PlansModule],
    })
      .overrideProvider(ACCESS_TOKEN_VERIFIER)
      .useValue({
        verify: async () => ({ userId: 'test-user' }),
      })
      .overrideProvider(GROUP_STORE)
      .useValue(groupStore)
      .compile();

    try {
      const store = moduleRef.get(InMemoryStore);

      const groupRepository = moduleRef.get<GroupRepository>(GROUP_REPOSITORY);

      const groupMemberRepository = moduleRef.get<GroupMemberRepository>(
        GROUP_MEMBER_REPOSITORY,
      );

      const planRepository =
        moduleRef.get<InMemoryPlanRepository>(PLAN_REPOSITORY);

      const revisionRepository = moduleRef.get<InMemoryPlanRevisionRepository>(
        PLAN_REVISION_REPOSITORY,
      );

      const publicationRepository =
        moduleRef.get<InMemoryPublicationRepository>(PUBLICATION_REPOSITORY);

      // Groups are read through the shared group store, not a private copy.
      expect(groupRepository).toBeInstanceOf(GroupStoreGroupRepository);
      expect(groupMemberRepository).toBeInstanceOf(
        GroupStoreGroupMemberRepository,
      );

      expect(planRepository).toBeInstanceOf(InMemoryPlanRepository);
      expect(revisionRepository).toBeInstanceOf(InMemoryPlanRevisionRepository);
      expect(publicationRepository).toBeInstanceOf(
        InMemoryPublicationRepository,
      );

      const plan: Plan = {
        id: 'plan-di-test',
        ownerId: 'user-1',
        groupId: 'group-1',
        currentRevisionId: 'revision-di-test',
        currentRevisionNumber: 1,
        status: 'draft',
      };

      const revision: PlanRevision = {
        id: 'revision-di-test',
        planId: plan.id,
        revisionNumber: 1,
        content: {},
        etag: '"revision-di-test"',
        createdAt: new Date('2026-11-22T10:00:00.000Z'),
      };

      const publication: Publication = {
        id: 'publication-di-test',
        planId: plan.id,
        revisionId: revision.id,
        publishedBy: 'user-1',
        snapshot: {},
        publishedAt: new Date('2026-11-22T10:00:00.000Z'),
        groupId: 'group-di-test',
        responseBody: {},
      };

      store.plans.set(plan.id, plan);
      store.revisions.set(revision.id, revision);
      store.publications.set(publication.id, publication);

      groupStore.seedGroup('group-di-test', {
        totalBudgetVnd: 5_000_000,
        ownerId: 'user-1',
      });

      groupStore.seedMember('group-di-test', {
        userId: 'user-1',
        role: 'owner',
        spendingCapVnd: 2_000_000,
      });

      await expect(planRepository.findById(plan.id)).resolves.toEqual(plan);

      await expect(revisionRepository.findById(revision.id)).resolves.toEqual(
        revision,
      );

      await expect(
        revisionRepository.findByEtag(plan.id, revision.etag),
      ).resolves.toEqual(revision);

      await expect(
        publicationRepository.findByPlanAndRevision(
          publication.planId,
          publication.revisionId,
        ),
      ).resolves.toEqual(publication);

      await expect(groupRepository.findById('group-di-test')).resolves.toEqual({
        id: 'group-di-test',
        budgetVnd: 5_000_000,
      });

      await expect(
        groupMemberRepository.findByGroupAndUser('group-di-test', 'user-1'),
      ).resolves.toEqual({
        groupId: 'group-di-test',
        userId: 'user-1',
        status: 'active',
        spendingCapVnd: 2_000_000,
      });

      await expect(
        groupMemberRepository.findByGroupId('group-di-test'),
      ).resolves.toEqual([
        {
          groupId: 'group-di-test',
          userId: 'user-1',
          status: 'active',
          spendingCapVnd: 2_000_000,
        },
      ]);
    } finally {
      await moduleRef.close();
    }
  });
});
