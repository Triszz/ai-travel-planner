import type { PricedScheduleItem } from '../../domain/budget-calculator.js';
import { BudgetCalculationError } from '../../domain/budget-calculator.js';
import type {
  PricedItemProvider,
  PricedItemReference,
} from '../../domain/priced-item-provider.js';
import type { MenuItemRepository } from '../../../places/repositories/place.repository.js';

/**
 * Prices read from the persisted menu items (PostgreSQL in production).
 *
 * The dataset is the only price source: an item is priced by looking up the
 * menu of its place by the stable `(placeId, itemId)` pair. Nothing is
 * cached in a map that another process could leave empty, and nothing is
 * defaulted:
 *
 * - an unknown place or item throws `item-price-not-found`;
 * - a price that is not a non-negative safe integer throws
 *   `invalid-item-price`.
 *
 * Both codes are the ones `calculateBudget` already uses, so a missing price
 * surfaces as the same domain error whether it is detected here or there,
 * and never as a zero.
 */
export class MenuItemPricedItemProvider implements PricedItemProvider {
  constructor(private readonly menuItems: MenuItemRepository) {}

  async findPrices(
    items: readonly PricedItemReference[],
  ): Promise<PricedScheduleItem[]> {
    const menusByPlaceId = new Map<
      string,
      Awaited<ReturnType<MenuItemRepository['findByPlaceId']>>
    >();
    const prices: PricedScheduleItem[] = [];

    for (const item of items) {
      let menu = menusByPlaceId.get(item.placeId);

      if (menu === undefined) {
        menu = await this.menuItems.findByPlaceId(item.placeId);
        menusByPlaceId.set(item.placeId, menu);
      }

      const found = menu.find((entry) => entry.itemId === item.itemId);

      if (found === undefined) {
        throw new PriceLookupError('item-price-not-found');
      }

      if (!Number.isSafeInteger(found.priceVnd) || found.priceVnd < 0) {
        throw new PriceLookupError('invalid-item-price');
      }

      prices.push({
        placeId: item.placeId,
        itemId: item.itemId,
        unitPriceVnd: found.priceVnd,
      });
    }

    return prices;
  }
}

/**
 * A price that cannot be trusted.
 *
 * It extends `BudgetCalculationError` so the draft preview and Save report
 * the same reason code for the same data problem, whichever layer detects it.
 */
export class PriceLookupError extends BudgetCalculationError {
  constructor(code: string) {
    super(code);

    this.name = 'PriceLookupError';
  }
}
