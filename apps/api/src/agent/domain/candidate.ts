/**
 * Candidate and menu domain logic.
 *
 * Candidate eligibility is **not** re-implemented here: it is the existing
 * rule in `places/domain/place-eligibility.ts` (`isEligiblePlace`), which the
 * search endpoint already applies. A place is a candidate when it has valid
 * opening hours, a valid ticket price and at least one valid menu item
 * (product owners' decision 1, P4).
 *
 * The menu rule: every stored item is returned, in ascending `itemId` order.
 * The published data has 1-8 items per place, so nothing is hidden and nothing
 * is invented. An unusable item is dropped rather than returned with a bad
 * price.
 */

import {
  isEligiblePlace,
  isValidMenuItem,
} from '../../places/domain/place-eligibility.js';
import type { MenuItem, Place } from '../../places/domain/place.js';

/** Whether a place may be offered to the agent as a candidate. */
export function isCandidatePlace(
  place: Place,
  menuItems: readonly MenuItem[],
): boolean {
  return isEligiblePlace(place, menuItems);
}

/**
 * The menu of a place: every valid stored item, ordered by `itemId`.
 *
 * A stable order matters: the same data must always produce the same tool
 * output, so a replayed run is byte-identical.
 */
export function menuOf(menuItems: readonly MenuItem[]): MenuItem[] {
  return menuItems
    .filter((entry) => isValidMenuItem(entry))
    .slice()
    .sort((left, right) =>
      left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0,
    );
}
