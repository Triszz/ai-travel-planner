import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { configureApp } from '../../src/configure-app.js';
import { PlacesModule } from '../../src/places/places.module.js';

/**
 * The integration test against a real PostgreSQL database.
 *
 * The test is skipped when `DATABASE_URL` is not set or the database cannot be
 * reached, so the ordinary test run never depends on Docker. To run it:
 *
 * ```
 * docker compose up -d postgres
 * DATABASE_URL=postgresql://<user>:<password>@127.0.0.1:<port>/ai_travel_planner \
 *   npm run test:integration --workspace=api
 * ```
 *
 * The database must contain the imported dataset. Run
 * `npm run import:dataset --workspace=api` first.
 */

const connectionString = process.env.DATABASE_URL;

async function isDatabaseReachable(): Promise<boolean> {
  if (!connectionString) {
    return false;
  }

  try {
    const { createPrismaClient } =
      await import('../../src/places/repositories/prisma-client.js');

    const prisma = createPrismaClient(connectionString);

    try {
      await prisma.$queryRaw`SELECT 1`;

      return true;
    } finally {
      await prisma.$disconnect();
    }
  } catch {
    return false;
  }
}

const reachable = await isDatabaseReachable();

describe.skipIf(!reachable)('Places API (PostgreSQL integration)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [PlacesModule],
    }).compile();

    app = moduleFixture.createNestApplication();

    configureApp(app);

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns every eligible place of the imported dataset', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ limit: '200' })
      .expect(200);

    // The dataset has 150 places. All of them have opening hours, a ticket
    // price and at least one menu item, so all of them are eligible
    // candidates.
    expect(response.body.total).toBe(150);
    expect(response.body.items).toHaveLength(150);
  });

  it('filters by category against the database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ category: 'museum', limit: '200' })
      .expect(200);

    expect(response.body.items.length).toBeGreaterThan(0);

    for (const place of response.body.items) {
      expect(place.category).toBe('museum');
    }
  });

  it('filters by district against the database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ district: 'Quận 1', limit: '200' })
      .expect(200);

    expect(response.body.items.length).toBeGreaterThan(0);

    for (const place of response.body.items) {
      expect(place.district).toBe('Quận 1');
    }
  });

  it('filters by price level against the database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ priceLevel: '1', limit: '200' })
      .expect(200);

    expect(response.body.items.length).toBeGreaterThan(0);

    for (const place of response.body.items) {
      expect(place.priceLevel).toBe(1);
    }
  });

  it('filters by weekday and time against the database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ weekday: 'mon', time: '10:00', limit: '200' })
      .expect(200);

    expect(response.body.items.length).toBeGreaterThan(0);

    for (const place of response.body.items) {
      expect(place.openingStatus.open).toBe(true);
    }
  });

  it('returns a place with its menu items from the database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places/p001')
      .expect(200);

    expect(response.body.place.id).toBe('p001');
    expect(response.body.menuItems.length).toBeGreaterThan(0);
    expect(response.body.menuItems[0].placeId).toBe('p001');
    expect(response.body.openingHours).not.toBeNull();
  });

  it('never returns an ineligible place', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ limit: '200' })
      .expect(200);

    for (const place of response.body.items) {
      expect(place.ticketPriceVnd).toBeGreaterThanOrEqual(0);
    }
  });

  it('sorts the results deterministically', async () => {
    const first = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ limit: '200' })
      .expect(200);

    const second = await request(app.getHttpServer())
      .get('/api/v1/places')
      .query({ limit: '200' })
      .expect(200);

    expect(first.body.items.map((place: { id: string }) => place.id)).toEqual(
      second.body.items.map((place: { id: string }) => place.id),
    );
  });
});
