import { WEEKDAYS } from './opening-hours.js';
import type { MenuItem, Place } from './place.js';
import { MAX_PRICE_LEVEL, MENU_ITEM_KINDS, MIN_PRICE_LEVEL } from './place.js';

/**
 * Candidate eligibility.
 *
 * A place may only be offered as a candidate (to a user, and later on to the
 * agent) when the dataset actually describes enough of it to build a schedule:
 *
 * 1. It has valid opening hours.
 * 2. It has a valid ticket price.
 * 3. It has at least one valid menu item.
 *
 * Missing data is never replaced by a default. A place that fails any of the
 * three checks is excluded from the search results rather than being shown
 * with an invented opening time or price.
 */

/** Whether the opening hours of a place describe at least one usable period. */
export function hasValidOpeningHours(place: Place): boolean {
  const hours = place.openingHours;

  if (hours === null) {
    return false;
  }

  let validPeriods = 0;

  for (const weekday of WEEKDAYS) {
    const periods = hours[weekday];

    if (!Array.isArray(periods)) {
      return false;
    }

    for (const period of periods) {
      if (
        !Number.isInteger(period.startMinute) ||
        !Number.isInteger(period.endMinute) ||
        period.startMinute < 0 ||
        period.startMinute >= 1440 ||
        period.endMinute <= period.startMinute ||
        period.endMinute > 1560
      ) {
        return false;
      }

      validPeriods += 1;
    }
  }

  // A place that is closed for the whole week has no usable schedule, so it
  // cannot be offered as a candidate. A place is only required to have *one*
  // valid period somewhere in the week.
  return validPeriods > 0;
}

/** Whether the ticket price of a place is a usable, non-negative integer VND amount. */
export function hasValidTicketPrice(place: Place): boolean {
  return (
    Number.isInteger(place.ticketPriceVnd) &&
    place.ticketPriceVnd >= 0 &&
    Number.isInteger(place.priceLevel) &&
    place.priceLevel >= MIN_PRICE_LEVEL &&
    place.priceLevel <= MAX_PRICE_LEVEL
  );
}

/**
 * Whether a menu item is usable: it has a name, a known kind and an integer
 * price.
 *
 * The kind must be one of the four kinds the dataset publishes (`ticket`,
 * `food`, `drink`, `service`). The parser rejects anything else, so the
 * eligibility rule applies the same set rather than accepting an unknown
 * kind.
 */
export function isValidMenuItem(item: MenuItem): boolean {
  return (
    typeof item.name === 'string' &&
    item.name.trim().length > 0 &&
    (MENU_ITEM_KINDS as readonly string[]).includes(item.kind) &&
    Number.isInteger(item.priceVnd) &&
    item.priceVnd >= 0
  );
}

/**
 * Whether a place may be offered as a candidate.
 *
 * @param place     The place to check.
 * @param menuItems The menu items that belong to the place.
 */
export function isEligiblePlace(
  place: Place,
  menuItems: readonly MenuItem[],
): boolean {
  if (!hasValidOpeningHours(place)) {
    return false;
  }

  if (!hasValidTicketPrice(place)) {
    return false;
  }

  return menuItems.some((item) => isValidMenuItem(item));
}
