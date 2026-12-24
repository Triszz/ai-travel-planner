import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { ACCESS_TOKEN_VERIFIER } from '../auth/access-token-verifier.js';
import { GROUP_STORE } from '../groups/group.store.js';
import { InMemoryGroupStore } from '../groups/in-memory-group.store.js';
import { MENU_ITEM_REPOSITORY } from '../places/repositories/repository.tokens.js';
import type { MenuItemRepository } from '../places/repositories/place.repository.js';

import { PlansModule } from './plans.module.js';

import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import { GroupStoreGroupMemberRepository } from './repositories/group-store.group-member.repository.js';
import { GroupStoreGroupRepository } from './repositories/group-store.group.repository.js';
import { PrismaPlanEditorRepository } from './repositories/prisma/prisma-plan-editor.repository.js';
import { PrismaPlanRepository } from './repositories/prisma/prisma-plan.repository.js';
import { PrismaPlanRevisionRepository } from './repositories/prisma/prisma-plan-revision.repository.js';
import { PrismaPublicationRepository } from './repositories/prisma/prisma-publication.repository.js';
import { MenuItemPricedItemProvider } from './repositories/prisma/menu-item-priced-item.provider.js';
import { InMemoryPlanRepository } from './repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryPlanRevisionRepository } from './repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPublicationRepository } from './repositories/in-memory/in-memory-publication.repository.js';
import { PRICED_ITEM_PROVIDER } from './domain/priced-item-provider.js';

import {
  GROUP_MEMBER_REPOSITORY,
  GROUP_REPOSITORY,
  PLAN_EDITOR_REPOSITORY,
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from './repositories/repository.tokens.js';

describe('PlansModule dependency injection', () => {
  it('should inject the PostgreSQL-backed plan, revision, publication and price providers', async () => {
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
      const groupRepository = moduleRef.get<GroupRepository>(GROUP_REPOSITORY);

      const groupMemberRepository = moduleRef.get<GroupMemberRepository>(
        GROUP_MEMBER_REPOSITORY,
      );

      const planEditorRepository = moduleRef.get(PLAN_EDITOR_REPOSITORY);
      const planRepository = moduleRef.get(PLAN_REPOSITORY);
      const revisionRepository = moduleRef.get(PLAN_REVISION_REPOSITORY);
      const publicationRepository = moduleRef.get(PUBLICATION_REPOSITORY);
      const pricedItemProvider = moduleRef.get(PRICED_ITEM_PROVIDER);

      // Groups are read through the shared group store, not a private copy.
      expect(groupRepository).toBeInstanceOf(GroupStoreGroupRepository);
      expect(groupMemberRepository).toBeInstanceOf(
        GroupStoreGroupMemberRepository,
      );

      // B-03: production persistence is PostgreSQL, never the in-memory maps.
      expect(planEditorRepository).toBeInstanceOf(PrismaPlanEditorRepository);
      expect(planRepository).toBeInstanceOf(PrismaPlanRepository);
      expect(revisionRepository).toBeInstanceOf(PrismaPlanRevisionRepository);
      expect(publicationRepository).toBeInstanceOf(PrismaPublicationRepository);

      expect(planRepository).not.toBeInstanceOf(InMemoryPlanRepository);
      expect(revisionRepository).not.toBeInstanceOf(
        InMemoryPlanRevisionRepository,
      );
      expect(publicationRepository).not.toBeInstanceOf(
        InMemoryPublicationRepository,
      );

      // B-04: prices come from the persisted menu items, not an empty map.
      expect(pricedItemProvider).toBeInstanceOf(MenuItemPricedItemProvider);
    } finally {
      await moduleRef.close();
    }
  });

  it('should price an item from the menu item repository it is given', async () => {
    const menuItems: MenuItemRepository = {
      findByPlaceId: async (placeId: string) => [
        {
          itemId: `${placeId}-m1`,
          placeId,
          name: 'Ticket',
          kind: 'ticket',
          priceVnd: 60_000,
        },
      ],
    };

    const moduleRef = await Test.createTestingModule({
      imports: [PlansModule],
    })
      .overrideProvider(ACCESS_TOKEN_VERIFIER)
      .useValue({ verify: async () => ({ userId: 'test-user' }) })
      .overrideProvider(GROUP_STORE)
      .useValue(new InMemoryGroupStore())
      .overrideProvider(MENU_ITEM_REPOSITORY)
      .useValue(menuItems)
      .compile();

    try {
      const provider = moduleRef.get(PRICED_ITEM_PROVIDER);

      await expect(
        provider.findPrices([{ placeId: 'p001', itemId: 'p001-m1' }]),
      ).resolves.toEqual([
        { placeId: 'p001', itemId: 'p001-m1', unitPriceVnd: 60_000 },
      ]);
    } finally {
      await moduleRef.close();
    }
  });
});
