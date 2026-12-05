import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { configureApp } from '../../src/configure-app.js';
import { PlacesModule } from '../../src/places/places.module.js';
import {
  buildTestOpeningHours,
  InMemoryPlaceRepository,
} from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';

function buildPlace(overrides: Partial<PlaceWithMenu> = {}): PlaceWithMenu {
  return {
    id: 'p001',
    name: 'Bảo tàng Chứng tích Chiến tranh',
    nameEn: 'War Remnants Museum',
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 3',
    address: '28 Võ Văn Tần, Quận 3, TP.HCM',
    lat: 10.7795,
    lon: 106.692,
    coordPrecision: 'poi',
    description: 'Bảo tàng trưng bày hình ảnh, hiện vật.',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60000,
    priceLevel: 2,
    typicalDurationMin: 120,
    openingHours: buildTestOpeningHours({
      mon: [{ startMinute: 600, endMinute: 1020 }],
      sat: [{ startMinute: 540, endMinute: 1320 }],
      sun: [{ startMinute: 540, endMinute: 1320 }],
    }),
    openingHoursNote: null,
    interests: ['history', 'culture'],
    sources: [{ url: 'https://example.org', covers: ['hours', 'prices'] }],
    menuItems: [
      {
        itemId: 'p001-m1',
        placeId: 'p001',
        name: 'Vé thông thường (người lớn)',
        kind: 'ticket',
        priceVnd: 60000,
      },
      {
        itemId: 'p001-m2',
        placeId: 'p001',
        name: 'Vé giảm 50%',
        kind: 'ticket',
        priceVnd: 30000,
      },
    ],
    ...overrides,
  };
}

const PLACES: PlaceWithMenu[] = [
  buildPlace(),
  buildPlace({
    id: 'p002',
    name: 'Chợ Bến Thành',
    nameEn: 'Ben Thanh Market',
    category: 'market',
    categoryVi: 'Chợ',
    district: 'Quận 1',
    ticketPriceVnd: 0,
    priceLevel: 1,
    openingHours: buildTestOpeningHours({
      sun: [{ startMinute: 540, endMinute: 1320 }],
    }),
    menuItems: [
      {
        itemId: 'p002-m1',
        placeId: 'p002',
        name: 'Vào cửa',
        kind: 'service',
        priceVnd: 0,
      },
    ],
  }),
  buildPlace({
    id: 'p003',
    name: 'Quán cà phê bí mật',
    nameEn: null,
    category: 'cafe',
    categoryVi: 'Cà phê & trà',
    district: 'Quận 1',
    ticketPriceVnd: 0,
    priceLevel: 2,
    openingHours: buildTestOpeningHours({
      tue: [{ startMinute: 420, endMinute: 1200 }],
    }),
    menuItems: [
      {
        itemId: 'p003-m1',
        placeId: 'p003',
        name: 'Cà phê sữa đá',
        kind: 'drink',
        priceVnd: 35000,
      },
    ],
  }),
  buildPlace({
    id: 'p004',
    name: 'Địa điểm không đủ dữ liệu',
    category: 'landmark',
    categoryVi: 'Địa danh & công trình',
    district: 'Quận 1',
    openingHours: null,
    menuItems: [],
  }),
];

async function createPlacesTestApp(): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [PlacesModule],
  })
    .overrideProvider(PLACE_REPOSITORY)
    .useValue(new InMemoryPlaceRepository(PLACES))
    .compile();

  const app = moduleFixture.createNestApplication();

  configureApp(app);

  await app.init();

  return app;
}

describe('Places API (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    app = await createPlacesTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /api/v1/places', () => {
    it('returns the places without any filter', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .expect(200);

      expect(response.body.items).toHaveLength(3);
      expect(response.body.total).toBe(3);
    });

    it('filters by category', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ category: 'museum' })
        .expect(200);

      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].id).toBe('p001');
    });

    it('filters by district', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ district: 'Quận 1' })
        .expect(200);

      expect(response.body.items).toHaveLength(2);
    });

    it('filters by price level', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ priceLevel: '1' })
        .expect(200);

      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].id).toBe('p002');
    });

    it('filters by weekday and time', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ weekday: 'mon', time: '10:00' })
        .expect(200);

      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].id).toBe('p001');
      expect(response.body.items[0].openingStatus.open).toBe(true);
    });

    it('combines multiple filters', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ category: 'cafe', district: 'Quận 1', priceLevel: '2' })
        .expect(200);

      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].id).toBe('p003');
    });

    it('returns an empty list when nothing matches', async () => {
      // `nightlife` is a valid category, but the fixture holds no such place.
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ category: 'nightlife' })
        .expect(200);

      expect(response.body.items).toHaveLength(0);
      expect(response.body.total).toBe(0);
    });

    it('excludes a place that is not eligible', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .expect(200);

      const ids = response.body.items.map((place: { id: string }) => place.id);

      expect(ids).not.toContain('p004');
    });

    it('rejects an invalid weekday', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ weekday: 'funday' })
        .expect(400);

      expect(response.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(response.body.code).toBe('INVALID_SEARCH_FILTER');
    });

    it('rejects an invalid time', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ time: '25:00' })
        .expect(400);
    });

    it('rejects an invalid price level', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ priceLevel: '99' })
        .expect(400);
    });

    it('ignores a weekday that is supplied without a time', async () => {
      // The contract states that the opening status is only evaluated when
      // both a weekday and a time are supplied, so no opening status is
      // returned and the search is not restricted by the opening hours.
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ weekday: 'mon' })
        .expect(200);

      expect(response.body.items).toHaveLength(3);
      expect(response.body.items[0].openingStatus).toBeUndefined();
    });

    it('ignores a time that is supplied without a weekday', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ time: '10:00' })
        .expect(200);

      expect(response.body.items).toHaveLength(3);
      expect(response.body.items[0].openingStatus).toBeUndefined();
    });

    it('rejects an unsupported category', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ category: 'spaceport' })
        .expect(400);

      expect(response.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(response.body.code).toBe('INVALID_SEARCH_FILTER');
      expect(response.body.status).toBe(400);
      expect(response.body.parameter).toBe('category');
    });

    it('rejects an unsupported district', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ district: 'Quận 99' })
        .expect(400);

      expect(response.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(response.body.code).toBe('INVALID_SEARCH_FILTER');
      expect(response.body.status).toBe(400);
      expect(response.body.parameter).toBe('district');
    });

    it('returns an empty list for a valid category without matching places', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ category: 'nightlife' })
        .expect(200);

      expect(response.body.items).toHaveLength(0);
      expect(response.body.total).toBe(0);
    });

    it('returns an empty list for a valid district without matching places', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ district: 'Củ Chi' })
        .expect(200);

      expect(response.body.items).toHaveLength(0);
      expect(response.body.total).toBe(0);
    });

    it('does not expose the internal database fields', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .expect(200);

      const place = response.body.items[0];

      expect(place.createdAt).toBeUndefined();
      expect(place.updatedAt).toBeUndefined();
      expect(place.openingPeriods).toBeUndefined();
    });

    it('limits the page size and keeps the full match count', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ limit: '2' })
        .expect(200);

      expect(response.body.items).toHaveLength(2);
      expect(response.body.total).toBe(3);
      expect(response.body.limit).toBe(2);
    });

    it('applies the offset', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places')
        .query({ offset: '1', limit: '2' })
        .expect(200);

      expect(response.body.items).toHaveLength(2);
      expect(response.body.items[0].id).not.toBe(response.body.items[1].id);
    });
  });

  describe('GET /api/v1/places/:placeId', () => {
    it('returns a place with its menu items', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places/p001')
        .expect(200);

      expect(response.body.place.id).toBe('p001');
      expect(response.body.place.name).toBe('Bảo tàng Chứng tích Chiến tranh');
      expect(response.body.menuItems).toHaveLength(2);
      expect(response.body.menuItems[0].itemId).toBe('p001-m1');
      expect(response.body.menuItems[0].priceVnd).toBe(60000);
      expect(response.body.eligible).toBe(true);
    });

    it('returns the opening hours of the place', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places/p001')
        .expect(200);

      const monday = response.body.openingHours.find(
        (day: { weekday: string }) => day.weekday === 'mon',
      );

      expect(monday.periods[0].start).toBe('10:00');
      expect(monday.periods[0].end).toBe('17:00');
      expect(monday.periods[0].overnight).toBe(false);
    });

    it('returns the menu items of the correct place', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places/p002')
        .expect(200);

      expect(response.body.menuItems).toHaveLength(1);
      expect(response.body.menuItems[0].placeId).toBe('p002');
    });

    it('returns 404 for an unknown place', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/places/p999')
        .expect(404);

      expect(response.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(response.body.code).toBe('PLACE_NOT_FOUND');
      expect(response.body.status).toBe(404);
    });
  });
});
