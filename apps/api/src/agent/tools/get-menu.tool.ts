import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { isCandidatePlace, menuOf } from '../domain/candidate.js';
import { parseToolArguments } from '../domain/tool-arguments.js';
import { defineTool, fail, ok, type ToolResult } from './tool.js';

/**
 * `get_menu`: the stored menu of a place.
 *
 * Every valid stored item is returned, in `itemId` order, so the output is
 * deterministic. An ineligible place is `NOT_CANDIDATE` (P4): a place with no
 * hours, no ticket price or no menu is never offered to the agent.
 * Prices come from the database, never from the model.
 */

const ARGUMENTS = {
  place: { kind: 'string', required: true },
} as const;

export interface MenuData {
  readonly placeId: string;
  readonly items: ReadonlyArray<{
    readonly itemId: string;
    readonly name: string;
    readonly kind: string;
    readonly priceVnd: number;
  }>;
}

export type PlaceLoader = (placeId: string) => Promise<PlaceWithMenu | null>;

export function getMenuTool(loadPlace: PlaceLoader) {
  return defineTool({
    name: 'get_menu',
    description:
      'Every stored menu item of a place with its price in VND, ordered by item id. Use it to choose items for a stop; prices are authoritative and must never be guessed.',
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      return parseToolArguments(raw, ARGUMENTS);
    },
    async execute(
      parsed: { place: string },
      _context,
    ): Promise<ToolResult<MenuData>> {
      let place: PlaceWithMenu | null;

      try {
        place = await loadPlace(parsed.place);
      } catch {
        return fail('NO_DATA', 'The place data is not available.');
      }

      if (!place) {
        return fail(
          'NOT_FOUND',
          `No place with id ${JSON.stringify(parsed.place)}.`,
        );
      }

      if (!isCandidatePlace(place, place.menuItems)) {
        return fail(
          'NOT_CANDIDATE',
          'This place has no usable menu, hours or ticket price, so it cannot be offered.',
        );
      }

      const items = menuOf(place.menuItems).map((entry) => ({
        itemId: entry.itemId,
        name: entry.name,
        kind: entry.kind,
        priceVnd: entry.priceVnd,
      }));

      if (items.length === 0) {
        return fail('NOT_CANDIDATE', 'This place has no usable menu item.');
      }

      return ok({ placeId: place.id, items });
    },
  });
}
