import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InMemorySavedPlaceRepository } from '../../src/saved-places/in-memory-saved-place.repository.js';
import { SAVED_PLACE_REPOSITORY } from '../../src/saved-places/saved-place.repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

/**
 * Contract: PA#5 scope part S3, the want-to-go list of "your places".
 *
 * Every case runs against the REAL authentication guard and the REAL token
 * verifier, with two distinct accounts, so "another member's list" is a real
 * second identity and not a second request under one account.
 *
 * A check-in, the map of visits and reviews are NOT covered here: they are not
 * implemented yet, and a test that pretended otherwise would be a false claim.
 */

interface Account {
  readonly token: string;
  readonly email: string;
}

function buildPlace(id: string, name: string): PlaceWithMenu {
  return {
    id,
    name,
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
}

describe('your places: the want-to-go list', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let mai: Account;
  let minh: Account;

  const places = new InMemoryPlaceRepository([
    buildPlace('p001', 'Quán Một'),
    buildPlace('p002', 'Quán Hai'),
    buildPlace('p003', 'Quán Ba'),
  ]);

  async function register(email: string, displayName: string) {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'correct-horse', displayName });

    expect(response.status).toBe(201);

    return { token: response.body.accessToken as string, email };
  }

  const list = (token: string) =>
    request(app.getHttpServer())
      .get('/api/v1/me/places')
      .set('Authorization', `Bearer ${token}`);

  const save = (token: string, placeId: string) =>
    request(app.getHttpServer())
      .put(`/api/v1/me/places/${placeId}`)
      .set('Authorization', `Bearer ${token}`);

  const remove = (token: string, placeId: string) =>
    request(app.getHttpServer())
      .delete(`/api/v1/me/places/${placeId}`)
      .set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    const created = await createAuthTestApp({
      overrides: [
        { token: PLACE_REPOSITORY, value: places },
        {
          token: SAVED_PLACE_REPOSITORY,
          value: new InMemorySavedPlaceRepository(
            new Map([
              [
                'p001',
                {
                  name: 'Quán Một',
                  categoryVi: 'Quán cà phê',
                  district: 'Quận 1',
                },
              ],
              [
                'p002',
                {
                  name: 'Quán Hai',
                  categoryVi: 'Quán cà phê',
                  district: 'Quận 1',
                },
              ],
              [
                'p003',
                {
                  name: 'Quán Ba',
                  categoryVi: 'Quán cà phê',
                  district: 'Quận 1',
                },
              ],
            ]),
          ),
        },
      ],
    });

    app = created.app;
    close = created.close;
    mai = await register('mai-places@example.com', 'Mai');
    minh = await register('minh-places@example.com', 'Minh');
  });

  afterAll(async () => {
    await close();
  });

  it('YP-01: a member with nothing saved gets an empty list, not an error', async () => {
    const response = await list(mai.token);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items: [], total: 0 });
  });

  it('YP-02: a saved place is returned with its summary and persists across requests', async () => {
    const saved = await save(mai.token, 'p001');

    expect(saved.status).toBe(200);
    expect(saved.body.total).toBe(1);
    expect(saved.body.items[0]).toMatchObject({
      placeId: 'p001',
      name: 'Quán Một',
      categoryVi: 'Quán cà phê',
      district: 'Quận 1',
    });

    // A separate read, as a reload would do.
    const read = await list(mai.token);

    expect(read.body.total).toBe(1);
    expect(read.body.items[0].placeId).toBe('p001');
  });

  it('YP-03: saving the same place twice keeps one entry and the first time', async () => {
    const first = await save(mai.token, 'p002');
    const firstAt = first.body.items.find(
      (entry: { placeId: string }) => entry.placeId === 'p002',
    ).savedAt;

    const second = await save(mai.token, 'p002');
    const secondAt = second.body.items.find(
      (entry: { placeId: string }) => entry.placeId === 'p002',
    ).savedAt;

    // Deterministic: no duplicate row, and the original time is kept.
    expect(
      second.body.items.filter(
        (entry: { placeId: string }) => entry.placeId === 'p002',
      ),
    ).toHaveLength(1);
    expect(secondAt).toBe(firstAt);
  });

  it('YP-04: another member sees only their own list', async () => {
    // Mai has p001 and p002; Minh has nothing yet.
    expect((await list(minh.token)).body).toEqual({ items: [], total: 0 });

    await save(minh.token, 'p003');

    const minhList = await list(minh.token);
    const maiList = await list(mai.token);

    expect(
      minhList.body.items.map((entry: { placeId: string }) => entry.placeId),
    ).toEqual(['p003']);
    // Mai's list is unchanged by Minh's save.
    expect(
      maiList.body.items
        .map((entry: { placeId: string }) => entry.placeId)
        .sort(),
    ).toEqual(['p001', 'p002']);
  });

  it("YP-05: one member cannot remove another member's entry", async () => {
    // Minh tries to delete a place only Mai saved.
    const response = await remove(minh.token, 'p001');

    // Not an error, but nothing happened: the delete is scoped to the caller.
    expect(response.status).toBe(200);
    expect(
      (await list(mai.token)).body.items.map(
        (entry: { placeId: string }) => entry.placeId,
      ),
    ).toContain('p001');
    expect((await list(minh.token)).body.items).toHaveLength(1);
  });

  it('YP-06: removing a saved place works, and removing it again is not an error', async () => {
    const removed = await remove(mai.token, 'p002');

    expect(removed.status).toBe(200);
    expect(
      removed.body.items.map((entry: { placeId: string }) => entry.placeId),
    ).not.toContain('p002');

    // Idempotent: a stale tab must not get a 500.
    const again = await remove(mai.token, 'p002');

    expect(again.status).toBe(200);
  });

  it('YP-07: an unknown place is refused with 404 and nothing is stored', async () => {
    const response = await save(mai.token, 'p999');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PLACE_NOT_FOUND');
    expect(
      (await list(mai.token)).body.items.map(
        (entry: { placeId: string }) => entry.placeId,
      ),
    ).not.toContain('p999');
  });

  it('YP-08: malformed place ids are refused with 400', async () => {
    for (const bad of ['%20', 'a'.repeat(500)]) {
      const response = await save(mai.token, bad);

      expect(response.status).toBe(400);
    }
  });

  it('YP-09: every route requires authentication', async () => {
    const server = app.getHttpServer();

    expect((await request(server).get('/api/v1/me/places')).status).toBe(401);
    expect((await request(server).put('/api/v1/me/places/p001')).status).toBe(
      401,
    );
    expect(
      (await request(server).delete('/api/v1/me/places/p001')).status,
    ).toBe(401);
  });

  it("YP-10: a user id cannot be smuggled in to read another member's list", async () => {
    // The route has no user id parameter at all: a query string is not read,
    // so the answer is still the caller's own list.
    const response = await request(app.getHttpServer())
      .get('/api/v1/me/places')
      .query({ userId: 'someone-else' })
      .set('Authorization', `Bearer ${mai.token}`);

    expect(response.status).toBe(200);
    expect(
      response.body.items.every(
        (entry: { placeId: string }) => entry.placeId !== 'p003',
      ),
    ).toBe(true);
  });
});
