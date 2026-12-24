import { Module } from '@nestjs/common';
import { join } from 'node:path';

import { AuthModule } from '../auth/auth.module.js';
import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { GroupsModule } from '../groups/groups.module.js';
import { GROUP_STORE, type GroupStore } from '../groups/group.store.js';
import { PlacesModule } from '../places/places.module.js';
import {
  MENU_ITEM_REPOSITORY,
  PLACE_REPOSITORY,
} from '../places/repositories/repository.tokens.js';
import type { PlaceRepository } from '../places/repositories/place.repository.js';
import type { MenuItemRepository } from '../places/repositories/place.repository.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { createReferenceDataLoader } from '../agent/http/reference-data.js';
import { travelMinutes as lookupTravelMinutes } from '../agent/domain/travel-matrix.js';
import { rainAt as lookupRain } from '../agent/domain/weather.js';
import { PlansController } from './plans.controller.js';
import { GroupPublicationsController } from './group-publications.controller.js';
import { RequestLifecycleController } from './request-lifecycle.controller.js';
import { TelemetryModule } from '../observability/telemetry.module.js';

import { InMemoryStore } from './repositories/in-memory/in-memory.store.js';
import { PrismaPlanRepository } from './repositories/prisma/prisma-plan.repository.js';
import { PrismaPlanRevisionRepository } from './repositories/prisma/prisma-plan-revision.repository.js';
import { PrismaPublicationRepository } from './repositories/prisma/prisma-publication.repository.js';
import { PrismaPlanEditorRepository } from './repositories/prisma/prisma-plan-editor.repository.js';
import { MenuItemPricedItemProvider } from './repositories/prisma/menu-item-priced-item.provider.js';
import { GroupStoreGroupRepository } from './repositories/group-store.group.repository.js';
import { GroupStoreGroupMemberRepository } from './repositories/group-store.group-member.repository.js';

import {
  PLAN_REPOSITORY,
  PLAN_EDITOR_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from './repositories/repository.tokens.js';

import {
  GROUP_REPOSITORY,
  GROUP_MEMBER_REPOSITORY,
  BUDGET_DATA_PROVIDER,
  PLAN_RULE_SOURCES,
  PLANNING_REQUEST_REPOSITORY,
} from './repositories/repository.tokens.js';

import { InMemoryBudgetDataProvider } from './repositories/in-memory/in-memory-budget-data-provider.js';

import { PRICED_ITEM_PROVIDER } from './domain/priced-item-provider.js';

import type { PlanRepository } from './repositories/plan.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { PlanningRequestRepository } from './repositories/planning-request.repository.js';
import { PrismaPlanningRequestRepository } from './repositories/prisma/prisma-planning-request.repository.js';
import type { PricedItemProvider } from './domain/priced-item-provider.js';
import type { PlanRevisionRepository } from './repositories/plan-revision.repository.js';
import type { PublicationRepository } from './repositories/publication.repository.js';
import type { PlanEditorRepository } from './repositories/plan-editor.repository.js';

import { DefaultPlanValidator } from './domain/plan-validator.impl.js';
import type { BudgetDataProvider } from './domain/budget-data-provider.js';
import type { PlanRuleSources } from './domain/plan-validator.js';
import { PlanDraftService } from './plan-draft.service.js';
import { USER_REPOSITORY } from '../auth/users/user.repository.js';
import type { UserDirectory } from '../auth/users/user-directory.js';

/**
 * The trusted sources the M6 rules read at Save.
 *
 * The same repositories and reference files the agent tools use: places from
 * `PLACE_REPOSITORY`, travel time and weather from `data/*.json`. A missing
 * matrix entry or a missing rain hour answers `null`, which the rules report
 * as a violation rather than treating as zero.
 */
function defaultDataDir(): string {
  return process.env.DATA_DIR ?? join(process.cwd(), '..', '..', 'data');
}

@Module({
  imports: [
    AuthModule,
    GroupsModule,
    PlacesModule,
    DatabaseModule,
    TelemetryModule,
  ],
  controllers: [
    PlansController,
    GroupPublicationsController,
    RequestLifecycleController,
  ],
  providers: [
    AuthenticationGuard,

    // The in-memory store is kept only for the idempotency records of Save,
    // which are not (yet) persisted. Plans, revisions, publications and
    // prices all come from PostgreSQL.
    InMemoryStore,

    {
      provide: PLAN_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlanRepository =>
        new PrismaPlanRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },

    {
      provide: PLAN_REVISION_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlanRevisionRepository =>
        new PrismaPlanRevisionRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },

    {
      provide: PUBLICATION_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PublicationRepository =>
        new PrismaPublicationRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: PLAN_EDITOR_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlanEditorRepository =>
        new PrismaPlanEditorRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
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
      // The registry of requests the server minted. In-memory for the HTTP
      // tests (the harness overrides it), PostgreSQL in the application.
      provide: PLANNING_REQUEST_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlanningRequestRepository =>
        new PrismaPlanningRequestRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },

    {
      // The same persisted menu items the places API serves: one price
      // source for the agent's `compute_cost` and for Save's validator.
      provide: PRICED_ITEM_PROVIDER,
      useFactory: (menuItems: MenuItemRepository): PricedItemProvider =>
        new MenuItemPricedItemProvider(menuItems),
      inject: [MENU_ITEM_REPOSITORY],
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
        planEditors: PlanEditorRepository,
        users: UserDirectory,
        budgetData: BudgetDataProvider,
        planningRequests: PlanningRequestRepository,
      ) =>
        new PlanDraftService({
          plans,
          revisions,
          publications,
          groups,
          groupMembers,
          planEditors,
          users,
          budgetData,
          planningRequests,
        }),
      inject: [
        PLAN_REPOSITORY,
        PLAN_REVISION_REPOSITORY,
        PUBLICATION_REPOSITORY,
        GROUP_REPOSITORY,
        GROUP_MEMBER_REPOSITORY,
        PLAN_EDITOR_REPOSITORY,
        USER_REPOSITORY,
        BUDGET_DATA_PROVIDER,
        PLANNING_REQUEST_REPOSITORY,
      ],
    },
  ],
  // The agent's `validate_plan` tool uses the same validator as Save.
  exports: [DefaultPlanValidator],
})
export class PlansModule {}
