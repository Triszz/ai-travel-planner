import { describe, expect, it } from 'vitest';

import { InMemoryPlaceRepository } from '../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import { PlacesService } from '../places/places.service.js';
import { CheckInsService, parseRating } from './check-ins.service.js';
import {
  InMemoryCheckInRepository,
  InMemoryPlaceReviewRepository,
  type KnownPlace,
} from './in-memory-check-in.repository.js';

function buildPlace(
  id: string,
  name: string,
  lat = 10.7,
  lon = 106.7,
): PlaceWithMenu {
  return {
    id,
    name,
    nameEn: null,
    category: 'cafe',
    categoryVi: 'Quán cà phê',
    district: 'Quận 1',
    address: '1 Đường A',
    lat,
    lon,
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
}

const known = new Map<string, KnownPlace>([
  [
    'p001',
    {
      name: 'Quán Một',
      categoryVi: 'Quán cà phê',
      district: 'Quận 1',
      lat: 10.7,
      lon: 106.7,
    },
  ],
  [
    'p002',
    {
      name: 'Quán Hai',
      categoryVi: 'Quán cà phê',
      district: 'Quận 3',
      lat: 10.8,
      lon: 106.8,
    },
  ],
  // A place the dataset has no coordinates for.
  ['p003', { name: 'Quán Ba', categoryVi: 'Quán cà phê', district: 'Quận 5' }],
]);

function build() {
  const places = new PlacesService(
    new InMemoryPlaceRepository([
      buildPlace('p001', 'Quán Một'),
      buildPlace('p002', 'Quán Hai'),
      buildPlace('p003', 'Quán Ba'),
    ]),
  );
  const checkIns = new InMemoryCheckInRepository(known);
  const reviews = new InMemoryPlaceReviewRepository(known);

  return new CheckInsService({ checkIns, reviews, places });
}

describe('CheckInsService: visits', () => {
  it('CS-01: a member with no visit has an empty list and an empty map', async () => {
    const service = build();

    expect(await service.list('member-1')).toEqual({ items: [], total: 0 });
    expect(await service.visitMap('member-1')).toEqual({
      points: [],
      withoutCoordinates: [],
      total: 0,
    });
  });

  it('CS-02: checking in records the visit with a server timestamp', async () => {
    const list = await build().checkIn('member-1', 'p001');

    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ placeId: 'p001', name: 'Quán Một' });
    expect(Number.isNaN(Date.parse(list.items[0].checkedInAt))).toBe(false);
  });

  it('CS-03: checking in twice keeps one visit and the first time', async () => {
    const service = build();

    const first = await service.checkIn('member-1', 'p001');
    const second = await service.checkIn('member-1', 'p001');

    expect(second.total).toBe(1);
    expect(second.items[0].checkedInAt).toBe(first.items[0].checkedInAt);
  });

  it('CS-04: an unknown place is refused, and nothing is stored', async () => {
    const service = build();

    await expect(service.checkIn('member-1', 'p999')).rejects.toMatchObject({
      code: 'PLACE_NOT_FOUND',
      status: 404,
    });
    expect((await service.list('member-1')).total).toBe(0);
  });

  it('CS-05: a malformed place id is a 400, not a 404', async () => {
    await expect(build().checkIn('member-1', '   ')).rejects.toMatchObject({
      code: 'INVALID_PLACE_ID',
      status: 400,
    });
  });

  it('CS-06: one member never sees another member visits', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');

    expect((await service.list('member-2')).total).toBe(0);
    expect(await service.checkInStatus('member-2', 'p001')).toBe(false);
    expect((await service.visitMap('member-2')).points).toHaveLength(0);
  });

  it('CS-07: removing another member visit removes nothing', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');
    await service.removeCheckIn('member-2', 'p001');

    expect((await service.list('member-1')).total).toBe(1);
  });

  it('CS-08: the map draws a visited place and skips one without coordinates', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');
    await service.checkIn('member-1', 'p003');

    const map = await service.visitMap('member-1');

    expect(map.total).toBe(2);
    expect(map.points).toEqual([
      {
        placeId: 'p001',
        name: 'Quán Một',
        district: 'Quận 1',
        lat: 10.7,
        lon: 106.7,
      },
    ]);
    expect(map.withoutCoordinates).toEqual([
      { placeId: 'p003', name: 'Quán Ba' },
    ]);
  });

  it('CS-09: a place at 0,0 is drawn, not treated as missing', async () => {
    const places = new PlacesService(
      new InMemoryPlaceRepository([buildPlace('p000', 'Gốc', 0, 0)]),
    );
    const checkIns = new InMemoryCheckInRepository(
      new Map([
        [
          'p000',
          { name: 'Gốc', categoryVi: 'x', district: 'y', lat: 0, lon: 0 },
        ],
      ]),
    );
    const service = new CheckInsService({
      checkIns,
      reviews: new InMemoryPlaceReviewRepository(),
      places,
    });

    await service.checkIn('member-1', 'p000');

    expect((await service.visitMap('member-1')).points[0]).toMatchObject({
      placeId: 'p000',
      lat: 0,
      lon: 0,
    });
  });

  it('CS-10: an out-of-range coordinate is not drawn', async () => {
    const places = new PlacesService(
      new InMemoryPlaceRepository([buildPlace('p000', 'Sai', 999, 106.7)]),
    );
    const checkIns = new InMemoryCheckInRepository(
      new Map([
        [
          'p000',
          { name: 'Sai', categoryVi: 'x', district: 'y', lat: 999, lon: 106.7 },
        ],
      ]),
    );
    const service = new CheckInsService({
      checkIns,
      reviews: new InMemoryPlaceReviewRepository(),
      places,
    });

    await service.checkIn('member-1', 'p000');

    const map = await service.visitMap('member-1');
    expect(map.points).toHaveLength(0);
    expect(map.withoutCoordinates).toHaveLength(1);
  });
});

describe('CheckInsService: reviews', () => {
  it('CS-11: a review without a check-in is refused', async () => {
    const service = build();

    await expect(service.review('member-1', 'p001', 5)).rejects.toMatchObject({
      code: 'CHECK_IN_REQUIRED',
      status: 403,
    });
    expect((await service.listReviews('member-1')).total).toBe(0);
  });

  it('CS-12: a review after a check-in is accepted and returned', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');
    const result = await service.review('member-1', 'p001', 4);

    expect(result.canReview).toBe(true);
    expect(result.review).toMatchObject({ placeId: 'p001', rating: 4 });
  });

  it('CS-13: another member check-in does not unlock my review', async () => {
    const service = build();

    await service.checkIn('member-2', 'p001');

    await expect(service.review('member-1', 'p001', 5)).rejects.toMatchObject({
      code: 'CHECK_IN_REQUIRED',
    });
  });

  it('CS-14: ratings outside 1..5, decimals and strings are refused', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');

    for (const bad of [0, 6, 4.5, -1, '4', null, undefined, Number.NaN]) {
      await expect(
        service.review('member-1', 'p001', bad),
      ).rejects.toMatchObject({ code: 'INVALID_RATING' });
    }
  });

  it('CS-15: reviewing again edits the same review', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');
    await service.review('member-1', 'p001', 2);
    const second = await service.review('member-1', 'p001', 5);

    expect(second.review?.rating).toBe(5);
    expect((await service.listReviews('member-1')).total).toBe(1);
  });

  it('CS-16: another member cannot read or delete my review', async () => {
    const service = build();

    await service.checkIn('member-1', 'p001');
    await service.review('member-1', 'p001', 5);

    expect((await service.listReviews('member-2')).total).toBe(0);
    expect(await service.reviewEligibility('member-2', 'p001')).toMatchObject({
      review: null,
    });

    await service.removeReview('member-2', 'p001');

    expect(
      (await service.reviewEligibility('member-1', 'p001')).review?.rating,
    ).toBe(5);
  });

  it('CS-17: eligibility reports the stored visit and the existing review', async () => {
    const service = build();

    expect(await service.reviewEligibility('member-1', 'p001')).toMatchObject({
      checkedIn: false,
      canReview: false,
      review: null,
    });

    await service.checkIn('member-1', 'p001');
    const after = await service.reviewEligibility('member-1', 'p001');

    expect(after.checkedIn).toBe(true);
    expect(after.canReview).toBe(true);
    expect(after.checkedInAt).not.toBeNull();
  });

  it('CS-18: an unknown place cannot be reviewed even with a check-in', async () => {
    await expect(build().review('member-1', 'p999', 5)).rejects.toMatchObject({
      code: 'PLACE_NOT_FOUND',
    });
  });

  it('CS-19: parseRating accepts only whole stars', () => {
    expect(parseRating(1)).toBe(1);
    expect(parseRating(5)).toBe(5);
    expect(() => parseRating(3.5)).toThrow();
    expect(() => parseRating('3')).toThrow();
  });
});
