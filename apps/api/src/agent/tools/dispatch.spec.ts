import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { ToolRegistry } from './registry.js';
import { computeCostTool } from './compute-cost.tool.js';
import { validatePlanTool } from './validate-plan.tool.js';

/**
 * End-to-end tests through `ToolRegistry.dispatch`.
 *
 * They exist because the double-parse defect (Phase 8) was invisible when each
 * tool was invoked directly: `run` re-parsed the raw envelope that the registry
 * had already parsed. Only the dispatch path proves the contract.
 */

const hours = buildOpeningHours({
  mon: [['09:00', '17:00']],
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
  sat: [['09:00', '17:00']],
  sun: [['09:00', '17:00']],
});

function item(itemId: string, priceVnd: number): MenuItem {
  return { itemId, placeId: 'p001', name: itemId, kind: 'food', priceVnd };
}

function place(): PlaceWithMenu {
  const base: Place = {
    id: 'p001',
    name: 'Museum',
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A museum',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60_000,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: hours,
    openingHoursNote: null,
    interests: [],
    sources: [],
  };

  return { ...base, menuItems: [item('p001-m1', 100_000)] };
}

const context = { userId: 'u1', groupId: 'g1' };

const stop = {
  date: '2026-12-14',
  place: 'p001',
  start: '09:00',
  end: '10:00',
  items: [{ item: 'p001-m1', qty: 1, for: ['me'] }],
};

function costRegistry(): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register(
    computeCostTool({
      findPlace: async () => place(),
      findMembers: async () => [
        {
          groupId: 'g1',
          userId: 'u1',
          status: 'active',
          spendingCapVnd: 500_000,
        },
      ],
      findGroup: async () =>
        ({
          id: 'g1',
          name: 'G',
          budgetVnd: 1_000_000,
          ownerId: 'u1',
          members: [],
        }) as never,
    }),
  );

  return registry;
}

describe('dispatch path: compute_cost', () => {
  it('DP-01: valid arguments reach the cost calculation through the registry', async () => {
    const result = await costRegistry().dispatch(
      'compute_cost',
      { stops: [stop] },
      context,
    );

    expect(result).toMatchObject({ ok: true });

    if (result.ok) {
      // One member, 100,000 VND item, so the group total is 100,000 (D-1).
      expect((result.data as { groupTotal: number }).groupTotal).toBe(100_000);
    }
  });

  it('DP-02: a parsed stop list is not parsed again (no double-parse)', async () => {
    // A second parse would fail, because PlanStop[] has no `stops` envelope.
    const result = await costRegistry().dispatch(
      'compute_cost',
      { stops: [stop] },
      context,
    );

    expect(result.ok).toBe(true);
  });

  it('DP-03: invalid stops are rejected before any place lookup', async () => {
    let lookups = 0;
    const registry = new ToolRegistry();

    registry.register(
      computeCostTool({
        findPlace: async () => {
          lookups += 1;

          return place();
        },
        findMembers: async () => [],
        findGroup: async () => null,
      }),
    );

    const result = await registry.dispatch(
      'compute_cost',
      { stops: [{ ...stop, date: 'nope' }] },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(lookups).toBe(0);
  });

  it('DP-04: a model-supplied price is rejected as an unknown key', async () => {
    const result = await costRegistry().dispatch(
      'compute_cost',
      {
        stops: [
          {
            ...stop,
            items: [{ item: 'p001-m1', qty: 1, for: ['me'], price: 1 }],
          },
        ],
      },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });

  it('DP-05: a missing group is not treated as a zero budget', async () => {
    const registry = new ToolRegistry();

    registry.register(
      computeCostTool({
        findPlace: async () => place(),
        findMembers: async () => [
          {
            groupId: 'g1',
            userId: 'u1',
            status: 'active',
            spendingCapVnd: null,
          },
        ],
        findGroup: async () => null,
      }),
    );

    expect(
      await registry.dispatch('compute_cost', { stops: [stop] }, context),
    ).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });
});

describe('dispatch path: validate_plan', () => {
  function validationRegistry(onValidate: (stops: unknown) => void) {
    const registry = new ToolRegistry();

    registry.register(
      validatePlanTool({
        validate: async (stops) => {
          onValidate(stops);

          return { passed: true, violations: [] };
        },
      }),
    );

    return registry;
  }

  it('DP-06: valid arguments reach the validator through the registry', async () => {
    let received: unknown = null;
    const result = await validationRegistry((stops) => {
      received = stops;
    }).dispatch('validate_plan', { stops: [stop] }, context);

    expect(result).toMatchObject({ ok: true, data: { passed: true } });
    expect(Array.isArray(received)).toBe(true);
    expect((received as unknown[])[0]).toMatchObject({ place: 'p001' });
  });

  it('DP-07: invalid stops never reach the validator', async () => {
    let called = 0;
    const result = await validationRegistry(() => {
      called += 1;
    }).dispatch(
      'validate_plan',
      { stops: [{ ...stop, start: 'bad' }] },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(called).toBe(0);
  });

  it('DP-08: unknown identity keys are rejected', async () => {
    let called = 0;
    const result = await validationRegistry(() => {
      called += 1;
    }).dispatch('validate_plan', { stops: [stop], userId: 'u2' }, context);

    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(called).toBe(0);
  });
});
