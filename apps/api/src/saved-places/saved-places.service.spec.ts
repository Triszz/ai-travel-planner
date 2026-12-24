import { describe, expect, it } from 'vitest';

import { InMemoryPlaceRepository } from '../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import { PlacesService } from '../places/places.service.js';
import { InMemorySavedPlaceRepository } from './in-memory-saved-place.repository.js';
import { SavedPlacesService } from './saved-places.service.js';

const place: PlaceWithMenu = {
  id: 'p001',
  name: 'Quán Một',
  nameEn: null,
  category: 'cafe',
  categoryVi: 'Quán cà phê',
  district: 'Quận 1',
  address: '1 Đường A',
  lat: 10.7,
  lon: 106.7,
  coordPrecision: 'poi',
  description: 'Một quán cà phê.',
  indoorOutdoor: 'indoor',
  ticketPriceVnd: 0,
  priceLevel: 2,
  typicalDurationMin: 60,
  openingHours: null,
  openingHoursNote: null,
  interests: ['cafe'],
  sources: [],
  menuItems: [],
};

function build() {
  const places = new PlacesService(new InMemoryPlaceRepository([place]));
  const savedPlaces = new InMemorySavedPlaceRepository(
    new Map([
      [
        'p001',
        { name: 'Quán Một', categoryVi: 'Quán cà phê', district: 'Quận 1' },
      ],
    ]),
  );

  return new SavedPlacesService({ savedPlaces, places });
}

describe('SavedPlacesService', () => {
  it('YS-01: an empty list is the empty state, not an error', async () => {
    expect(await build().list('member-1')).toEqual({ items: [], total: 0 });
  });

  it('YS-02: saving an existing place adds it once', async () => {
    const service = build();

    const list = await service.save('member-1', 'p001');

    expect(list.total).toBe(1);
    expect(list.items[0].placeId).toBe('p001');
  });

  it('YS-03: saving twice is idempotent', async () => {
    const service = build();

    await service.save('member-1', 'p001');
    const twice = await service.save('member-1', 'p001');

    expect(twice.total).toBe(1);
  });

  it("YS-04: members do not see each other's lists", async () => {
    const service = build();

    await service.save('member-1', 'p001');

    expect((await service.list('member-2')).total).toBe(0);
  });

  it('YS-05: removing is scoped to the member and is idempotent', async () => {
    const service = build();

    await service.save('member-1', 'p001');

    // Another member's remove changes nothing.
    expect((await service.remove('member-2', 'p001')).total).toBe(0);
    expect((await service.list('member-1')).total).toBe(1);

    expect((await service.remove('member-1', 'p001')).total).toBe(0);
    expect((await service.remove('member-1', 'p001')).total).toBe(0);
  });

  it('YS-06: an unknown place is a 404, not a stored entry', async () => {
    const service = build();

    await expect(service.save('member-1', 'p999')).rejects.toMatchObject({
      status: 404,
      code: 'PLACE_NOT_FOUND',
    });
    expect((await service.list('member-1')).total).toBe(0);
  });

  it('YS-07: a blank or oversized id is a 400', async () => {
    const service = build();

    for (const bad of ['', '   ', 'a'.repeat(500)]) {
      await expect(service.save('member-1', bad)).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_PLACE_ID',
      });
    }
  });

  it('YS-08: isSaved is per member', async () => {
    const service = build();

    await service.save('member-1', 'p001');

    expect(await service.isSaved('member-1', 'p001')).toBe(true);
    expect(await service.isSaved('member-2', 'p001')).toBe(false);
  });
});
