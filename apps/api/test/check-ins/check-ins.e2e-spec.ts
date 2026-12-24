import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  InMemoryCheckInRepository,
  InMemoryPlaceReviewRepository,
} from '../../src/check-ins/in-memory-check-in.repository.js';
import {
  CHECK_IN_REPOSITORY,
  PLACE_REVIEW_REPOSITORY,
} from '../../src/check-ins/check-in.repository.js';
import { InMemorySavedPlaceRepository } from '../../src/saved-places/in-memory-saved-place.repository.js';
import { SAVED_PLACE_REPOSITORY } from '../../src/saved-places/saved-place.repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

/**
 * Contract: PA#5 scope part S3, check-in, the visit map and reviews.
 *
 * Every case runs against the REAL authentication guard and the REAL token
 * verifier, with two distinct accounts, so "another member's visit" is a real
 * second identity and not a second request under one account.
 *
 * The review rule is tested the way an attacker would meet it: by calling the
 * write endpoint directly with a rating and extra fields that claim
 * eligibility.
 */

interface Account {
  readonly token: string;
  readonly email: string;
}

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

describe('your places: check-in, visit map and reviews', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let mai: Account;
  let minh: Account;

  beforeAll(async () => {
    const created = await createAuthTestApp({
      overrides: [
        {
          token: SAVED_PLACE_REPOSITORY,
          value: new InMemorySavedPlaceRepository(
            new Map([
              [
                'p002',
                {
                  name: 'Quán Hai',
                  categoryVi: 'Quán cà phê',
                  district: 'Quận 1',
                },
              ],
            ]),
          ),
        },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository([
            buildPlace('p001', 'Quán Một'),
            buildPlace('p002', 'Quán Hai', 10.8, 106.8),
            // No coordinates in the dataset for this one.
            buildPlace('p003', 'Quán Ba', 0, 0),
          ]),
        },
        {
          token: CHECK_IN_REPOSITORY,
          value: new InMemoryCheckInRepository(
            new Map([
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
                  district: 'Quận 1',
                  lat: 10.8,
                  lon: 106.8,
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
        {
          token: PLACE_REVIEW_REPOSITORY,
          value: new InMemoryPlaceReviewRepository(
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
            ]),
          ),
        },
      ],
    });

    app = created.app;
    close = created.close;
    mai = await register('mai-visits@example.com', 'Mai');
    minh = await register('minh-visits@example.com', 'Minh');
  });

  afterAll(async () => {
    await close();
  });

  async function register(
    email: string,
    displayName: string,
  ): Promise<Account> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'correct-horse', displayName });

    expect(response.status).toBe(201);

    return { token: response.body.accessToken as string, email };
  }

  const checkIn = (token: string, placeId: string) =>
    request(app.getHttpServer())
      .put(`/api/v1/me/check-ins/${placeId}`)
      .set('Authorization', `Bearer ${token}`);

  const removeCheckIn = (token: string, placeId: string) =>
    request(app.getHttpServer())
      .delete(`/api/v1/me/check-ins/${placeId}`)
      .set('Authorization', `Bearer ${token}`);

  const listCheckIns = (token: string) =>
    request(app.getHttpServer())
      .get('/api/v1/me/check-ins')
      .set('Authorization', `Bearer ${token}`);

  const visitMap = (token: string) =>
    request(app.getHttpServer())
      .get('/api/v1/me/check-ins/map')
      .set('Authorization', `Bearer ${token}`);

  const review = (token: string, placeId: string, body: unknown) =>
    request(app.getHttpServer())
      .put(`/api/v1/me/reviews/${placeId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  const eligibility = (token: string, placeId: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/places/${placeId}/review-eligibility`)
      .set('Authorization', `Bearer ${token}`);

  it('CK-01: an unauthenticated check-in is rejected', async () => {
    const response = await request(app.getHttpServer()).put(
      '/api/v1/me/check-ins/p001',
    );

    expect(response.status).toBe(401);
  });

  it('CK-02: a member with no visit has an empty list and map', async () => {
    const list = await listCheckIns(mai.token);
    const map = await visitMap(mai.token);

    expect(list.status).toBe(200);
    expect(list.body).toEqual({ items: [], total: 0 });
    expect(map.body).toEqual({ points: [], withoutCoordinates: [], total: 0 });
  });

  it('CK-03: checking in is stored and returned', async () => {
    const response = await checkIn(mai.token, 'p001');

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(1);
    expect(response.body.items[0]).toMatchObject({
      placeId: 'p001',
      name: 'Quán Một',
    });
  });

  it('CK-04: checking in twice keeps one visit', async () => {
    const first = await checkIn(mai.token, 'p001');
    const second = await checkIn(mai.token, 'p001');

    expect(second.body.total).toBe(1);
    expect(second.body.items[0].checkedInAt).toBe(
      first.body.items[0].checkedInAt,
    );
  });

  it('CK-05: an unknown place is a 404 and a malformed id a 400', async () => {
    expect((await checkIn(mai.token, 'p999')).status).toBe(404);
    expect((await checkIn(mai.token, '%20%20')).status).toBe(400);
  });

  it('CK-06: another member does not see my visits', async () => {
    expect((await listCheckIns(minh.token)).body.total).toBe(0);
    expect((await visitMap(minh.token)).body.points).toEqual([]);
  });

  it('CK-07: another member cannot remove my visit', async () => {
    await removeCheckIn(minh.token, 'p001');

    expect((await listCheckIns(mai.token)).body.total).toBe(1);
  });

  it('CK-08: a body user id cannot spoof ownership', async () => {
    // Mai's id is not sent anywhere: the body is ignored entirely.
    const response = await request(app.getHttpServer())
      .put('/api/v1/me/check-ins/p002')
      .set('Authorization', `Bearer ${minh.token}`)
      .send({ userId: 'someone-else', placeId: 'p001' });

    expect(response.status).toBe(200);
    // It recorded Minh's own visit of p002, not a visit of p001 for anyone else.
    expect(
      response.body.items.map((i: { placeId: string }) => i.placeId),
    ).toEqual(['p002']);
    expect((await listCheckIns(mai.token)).body.total).toBe(1);
  });

  it('CK-09: the map shows only checked-in places, with real coordinates', async () => {
    const response = await visitMap(mai.token);

    expect(response.status).toBe(200);
    expect(response.body.points).toEqual([
      {
        placeId: 'p001',
        name: 'Quán Một',
        district: 'Quận 1',
        lat: 10.7,
        lon: 106.7,
      },
    ]);
  });

  it('CK-10: a visited place without coordinates is reported, not drawn', async () => {
    await checkIn(mai.token, 'p003');

    const response = await visitMap(mai.token);

    expect(response.body.total).toBe(2);
    expect(response.body.points).toHaveLength(1);
    expect(response.body.withoutCoordinates).toEqual([
      { placeId: 'p003', name: 'Quán Ba' },
    ]);

    await removeCheckIn(mai.token, 'p003');
  });

  it('CK-11: a want-to-go place does not appear as a visit', async () => {
    const saved = await request(app.getHttpServer())
      .put('/api/v1/me/places/p002')
      .set('Authorization', `Bearer ${mai.token}`);

    expect(saved.status).toBe(200);
    expect(saved.body.total).toBe(1);

    // Saved, but not visited: neither the visit list nor the map shows it.
    const list = await listCheckIns(mai.token);
    const map = await visitMap(mai.token);

    expect(
      list.body.items.map((i: { placeId: string }) => i.placeId),
    ).not.toContain('p002');
    expect(
      map.body.points.map((p: { placeId: string }) => p.placeId),
    ).not.toContain('p002');
  });

  it('RV-01: a review without a check-in is refused even when called directly', async () => {
    const response = await review(mai.token, 'p002', { rating: 5 });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('CHECK_IN_REQUIRED');
  });

  it('RV-02: a claimed checkedIn flag or user id does not bypass the rule', async () => {
    const response = await review(mai.token, 'p002', {
      rating: 5,
      checkedIn: true,
      userId: 'someone-else',
    });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('CHECK_IN_REQUIRED');
  });

  it('RV-03: another member check-in does not unlock my review', async () => {
    // Minh checked in at p002 in CK-08.
    expect((await listCheckIns(minh.token)).body.total).toBe(1);

    const response = await review(mai.token, 'p002', { rating: 5 });

    expect(response.status).toBe(403);
  });

  it('RV-04: a review after my own check-in is accepted', async () => {
    const response = await review(mai.token, 'p001', { rating: 4 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      checkedIn: true,
      canReview: true,
      review: { placeId: 'p001', rating: 4 },
    });
  });

  it('RV-05: bad ratings are rejected', async () => {
    for (const rating of [0, 6, 4.5, '4', null, true]) {
      const response = await review(mai.token, 'p001', { rating });

      expect(response.status).toBe(400);
    }
  });

  it('RV-06: a missing rating is rejected', async () => {
    expect((await review(mai.token, 'p001', {})).status).toBe(400);
  });

  it('RV-07: reviewing again edits the same review', async () => {
    const response = await review(mai.token, 'p001', { rating: 2 });

    expect(response.body.review.rating).toBe(2);

    const list = await request(app.getHttpServer())
      .get('/api/v1/me/reviews')
      .set('Authorization', `Bearer ${mai.token}`);

    expect(list.body.total).toBe(1);
  });

  it('RV-08: another member cannot read or delete my review', async () => {
    const list = await request(app.getHttpServer())
      .get('/api/v1/me/reviews')
      .set('Authorization', `Bearer ${minh.token}`);

    expect(list.body.total).toBe(0);

    await request(app.getHttpServer())
      .delete('/api/v1/me/reviews/p001')
      .set('Authorization', `Bearer ${minh.token}`);

    const mine = await eligibility(mai.token, 'p001');

    expect(mine.body.review.rating).toBe(2);
  });

  it('RV-09: eligibility is per member', async () => {
    const mine = await eligibility(mai.token, 'p001');
    const theirs = await eligibility(minh.token, 'p001');

    expect(mine.body).toMatchObject({ checkedIn: true, canReview: true });
    expect(theirs.body).toMatchObject({
      checkedIn: false,
      canReview: false,
      review: null,
    });
  });

  it('RV-10: removing my check-in does not silently keep the review readable as eligible', async () => {
    await removeCheckIn(mai.token, 'p001');

    const after = await eligibility(mai.token, 'p001');

    expect(after.body.checkedIn).toBe(false);
    expect(after.body.canReview).toBe(false);

    // Put the visit back so later cases see the documented state.
    await checkIn(mai.token, 'p001');
  });
});
