import { describe, expect, it, vi } from 'vitest';

import { MenuItemPricedItemProvider } from './menu-item-priced-item.provider.js';
import type { MenuItemRepository } from '../../../places/repositories/place.repository.js';
import type { MenuItem } from '../../../places/domain/place.js';

const menu: MenuItem[] = [
  {
    itemId: 'm1',
    placeId: 'p1',
    name: 'Ticket',
    kind: 'ticket',
    priceVnd: 60_000,
  },
  {
    itemId: 'm2',
    placeId: 'p1',
    name: 'Coffee',
    kind: 'drink',
    priceVnd: 35_000,
  },
  {
    itemId: 'm3',
    placeId: 'p2',
    name: 'Bowl',
    kind: 'food',
    priceVnd: 0,
  },
];

function repositoryOf(items: readonly MenuItem[]): MenuItemRepository {
  return {
    async findByPlaceId(placeId: string) {
      return items.filter((item) => item.placeId === placeId);
    },
  };
}

describe('MenuItemPricedItemProvider', () => {
  it('PRICE-001: returns the exact persisted price of a known item', async () => {
    const provider = new MenuItemPricedItemProvider(repositoryOf(menu));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'm1' }]),
    ).resolves.toEqual([{ placeId: 'p1', itemId: 'm1', unitPriceVnd: 60_000 }]);
  });

  it('PRICE-002: a second provider instance returns the same price', async () => {
    const first = new MenuItemPricedItemProvider(repositoryOf(menu));
    const second = new MenuItemPricedItemProvider(repositoryOf(menu));

    const reference = [{ placeId: 'p1', itemId: 'm2' }];

    await expect(first.findPrices(reference)).resolves.toEqual(
      await second.findPrices(reference),
    );
  });

  it('PRICE-003: rejects an unknown place', async () => {
    const provider = new MenuItemPricedItemProvider(repositoryOf(menu));

    await expect(
      provider.findPrices([{ placeId: 'unknown', itemId: 'm1' }]),
    ).rejects.toMatchObject({ code: 'item-price-not-found' });
  });

  it('PRICE-004: rejects an unknown item at a known place', async () => {
    const provider = new MenuItemPricedItemProvider(repositoryOf(menu));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'nope' }]),
    ).rejects.toMatchObject({ code: 'item-price-not-found' });
  });

  it('PRICE-005: rejects a missing price instead of treating it as zero', async () => {
    const withoutPrice = [
      { ...menu[0]!, priceVnd: undefined as unknown as number },
    ];
    const provider = new MenuItemPricedItemProvider(repositoryOf(withoutPrice));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'm1' }]),
    ).rejects.toMatchObject({ code: 'invalid-item-price' });
  });

  it('PRICE-006: rejects a negative price', async () => {
    const negative = [{ ...menu[0]!, priceVnd: -1 }];
    const provider = new MenuItemPricedItemProvider(repositoryOf(negative));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'm1' }]),
    ).rejects.toMatchObject({ code: 'invalid-item-price' });
  });

  it('PRICE-007: rejects a non-integer price', async () => {
    const fractional = [{ ...menu[0]!, priceVnd: 10.5 }];
    const provider = new MenuItemPricedItemProvider(repositoryOf(fractional));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'm1' }]),
    ).rejects.toMatchObject({ code: 'invalid-item-price' });
  });

  it('PRICE-008: accepts a real zero price as zero', async () => {
    const provider = new MenuItemPricedItemProvider(repositoryOf(menu));

    await expect(
      provider.findPrices([{ placeId: 'p2', itemId: 'm3' }]),
    ).resolves.toEqual([{ placeId: 'p2', itemId: 'm3', unitPriceVnd: 0 }]);
  });

  it('PRICE-009: duplicate references do not produce inconsistent prices', async () => {
    const provider = new MenuItemPricedItemProvider(repositoryOf(menu));

    const prices = await provider.findPrices([
      { placeId: 'p1', itemId: 'm1' },
      { placeId: 'p1', itemId: 'm1' },
    ]);

    expect(prices).toEqual([
      { placeId: 'p1', itemId: 'm1', unitPriceVnd: 60_000 },
      { placeId: 'p1', itemId: 'm1', unitPriceVnd: 60_000 },
    ]);
  });

  it('PRICE-010: a duplicated menu entry resolves to the first stored row', async () => {
    const duplicated = [menu[0]!, { ...menu[0]!, priceVnd: 999_000 }];
    const provider = new MenuItemPricedItemProvider(repositoryOf(duplicated));

    await expect(
      provider.findPrices([{ placeId: 'p1', itemId: 'm1' }]),
    ).resolves.toEqual([{ placeId: 'p1', itemId: 'm1', unitPriceVnd: 60_000 }]);
  });

  it('PRICE-011: reads each place menu once for several items', async () => {
    const repository = repositoryOf(menu);
    const spy = vi.spyOn(repository, 'findByPlaceId');

    const provider = new MenuItemPricedItemProvider(repository);

    await provider.findPrices([
      { placeId: 'p1', itemId: 'm1' },
      { placeId: 'p1', itemId: 'm2' },
    ]);

    expect(spy).toHaveBeenCalledTimes(1);
  });
});
