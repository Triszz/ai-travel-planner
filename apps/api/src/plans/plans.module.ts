import { Module } from '@nestjs/common';
import { join } from 'node:path';

import { AuthModule } from '../auth/auth.module.js';
import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { GroupsModule } from '../groups/groups.module.js';
import { GROUP_STORE, type GroupStore } from '../groups/group.store.js';
import { PlacesModule } from '../places/places.module.js';
import { PLACE_REPOSITORY } from '../places/repositories/repository.tokens.js';
import type { PlaceRepository } from '../places/repositories/place.repository.js';
import { createReferenceDataLoader } from '../agent/http/reference-data.js';
import { travelMinutes as lookupTravelMinutes } from '../agent/domain/travel-matrix.js';
import { rainAt as lookupRain } from '../agent/domain/weather.js';
import { PlansController } from './plans.controller.js';
import { GroupPublicationsController } from './group-publications.controller.js';

import { InMemoryStore } from './repositories/in-memory/in-memory.store.js';
import { InMemoryPlanRepository } from './repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPlanRevisionRepository } from './repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPublicationRepository } from './repositories/in-memory/in-memory-publication.repository.js';
import { GroupStoreGroupRepository } from './repositories/group-store.group.repository.js';
import { GroupStoreGroupMemberRepository } from './repositories/group-store.group-member.repository.js';

import {
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from './repositories/repository.tokens.js';

import {
  GROUP_REPOSITORY,
  GROUP_MEMBER_REPOSITORY,
  BUDGET_DATA_PROVIDER,
  PLAN_RULE_SOURCES,
} from './repositories/repository.tokens.js';

import { InMemoryPricedItemProvider } from './repositories/in-memory/in-memory-priced-item.provider.js';

import { InMemoryBudgetDataProvider } from './repositories/in-memory/in-memory-budget-data-provider.js';

import { PRICED_ITEM_PROVIDER } from './domain/priced-item-provider.js';

import type { PlanRepository } from './repositories/plan.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { PricedItemProvider } from './domain/priced-item-provider.js';
import type { PlanRevisionRepository } from './repositories/plan-revision.repository.js';
import type { PublicationRepository } from './repositories/publication.repository.js';

import { DefaultPlanValidator } from './domain/plan-validator.impl.js';
import type { BudgetDataProvider } from './domain/budget-data-provider.js';
import type { PlanRuleSources } from './domain/plan-validator.js';
import { PlanDraftService } from './plan-draft.service.js';

/**
 * The trusted sources the M6 rules read at Save.
 *
 * The same repositories and reference files the agent tools use: places from
 * `PLACE_REPOSITORY`, travel time and weather from `data/*.json`. A missing
 * matrix entry or a missing rain hour answers `null`, which the rules report
 * as a violation rather than treating as zero.
 */
function defaultDataDir(): string {
  return join(process.cwd(), '..', '..', 'data');
}

@Module({
  imports: [AuthModule, GroupsModule, PlacesModule],
  controllers: [PlansController, GroupPublicationsController],
  providers: [
    AuthenticationGuard,

    InMemoryStore,

    {
      provide: PLAN_REPOSITORY,
      useFactory: (store: InMemoryStore) => new InMemoryPlanRepository(store),
      inject: [InMemoryStore],
    },

    {
      provide: PLAN_REVISION_REPOSITORY,
      useFactory: (store: InMemoryStore) =>
        new InMemoryPlanRevisionRepository(store),
      inject: [InMemoryStore],
    },

    {
      provide: PUBLICATION_REPOSITORY,
      useFactory: (store: InMemoryStore) =>
        new InMemoryPublicationRepository(store),
      inject: [InMemoryStore],
    },
    {
      // Read through the one group store of the application, so a group
      // created through the groups API is the group a draft is checked
      // against.
      provide: GROUP_REPOSITORY,
      useFactory: (groups: GroupStore) => new GroupStoreGroupRepository(groups),
      inject: [GROUP_STORE],
    },
    {
      provide: GROUP_MEMBER_REPOSITORY,
      useFactory: (groups: GroupStore) =>
        new GroupStoreGroupMemberRepository(groups),
      inject: [GROUP_STORE],
    },

    {
      provide: PRICED_ITEM_PROVIDER,
      useFactory: (store: InMemoryStore) =>
        new InMemoryPricedItemProvider(store),
      inject: [InMemoryStore],
    },

    {
      provide: BUDGET_DATA_PROVIDER,
      useFactory: (
        planRepository: PlanRepository,
        groupRepository: GroupRepository,
        groupMemberRepository: GroupMemberRepository,
        pricedItemProvider: PricedItemProvider,
      ) =>
        new InMemoryBudgetDataProvider(
          planRepository,
          groupRepository,
          groupMemberRepository,
          pricedItemProvider,
        ),
      inject: [
        PLAN_REPOSITORY,
        GROUP_REPOSITORY,
        GROUP_MEMBER_REPOSITORY,
        PRICED_ITEM_PROVIDER,
      ],
    },
    {
      provide: PLAN_RULE_SOURCES,
      useFactory: (places: PlaceRepository): PlanRuleSources => {
        const referenceData = createReferenceDataLoader(defaultDataDir());

        return {
          findPlace: (placeId) => places.findById(placeId),
          travelMinutes: async (from, to) => {
            const { travelMatrix } = await referenceData();

            if (!travelMatrix) {
              return null;
            }

            const found = lookupTravelMinutes(travelMatrix, from, to);

            return found.kind === 'found' ? found.minutes : null;
          },
          rainAt: async (date, hour) => {
            const { weather } = await referenceData();

            if (!weather) {
              return null;
            }

            const found = lookupRain(weather, date, hour);

            return found.kind === 'found' ? found.percent : null;
          },
        };
      },
      inject: [PLACE_REPOSITORY],
    },
    {
      provide: DefaultPlanValidator,
      useFactory: (
        budgetDataProvider: BudgetDataProvider,
        ruleSources: PlanRuleSources,
      ) => new DefaultPlanValidator(budgetDataProvider, ruleSources),
      inject: [BUDGET_DATA_PROVIDER, PLAN_RULE_SOURCES],
    },
    {
      // The draft lifecycle around Save: create, read, edit (both
      // confirmations) and the group's published schedules.
      provide: PlanDraftService,
      useFactory: (
        plans: PlanRepository,
        revisions: PlanRevisionRepository,
        publications: PublicationRepository,
        groups: GroupRepository,
        groupMembers: GroupMemberRepository,
        budgetData: BudgetDataProvider,
      ) =>
        new PlanDraftService({
          plans,
          revisions,
          publications,
          groups,
          groupMembers,
          budgetData,
        }),
      inject: [
        PLAN_REPOSITORY,
        PLAN_REVISION_REPOSITORY,
        PUBLICATION_REPOSITORY,
        GROUP_REPOSITORY,
        GROUP_MEMBER_REPOSITORY,
        BUDGET_DATA_PROVIDER,
      ],
    },
  ],
  // The agent's `validate_plan` tool uses the same validator as Save.
  exports: [DefaultPlanValidator],
})
export class PlansModule {}
