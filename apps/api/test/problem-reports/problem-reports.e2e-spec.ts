import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InMemoryProblemReportRepository } from '../../src/problem-reports/in-memory-problem-report.repository.js';
import { PROBLEM_REPORT_REPOSITORY } from '../../src/problem-reports/problem-report.repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

/**
 * Contract: PA#5 scope part S8, "report a problem" on a stop.
 *
 * Every case runs against the REAL authentication guard and the REAL token
 * verifier, with two distinct accounts, so "another member's reports" is a
 * real second identity and not a second request under one account.
 *
 * The run id is covered as a correlation label only: it is stored as given and
 * filters the list, and it is never a way to reach another member's data.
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

describe('problem reports', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let mai: Account;
  let minh: Account;

  const places = new InMemoryPlaceRepository([
    buildPlace('p001', 'Quán Một'),
    buildPlace('p002', 'Quán Hai'),
  ]);

  async function register(email: string, displayName: string) {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'correct-horse', displayName });

    expect(response.status).toBe(201);

    return { token: response.body.accessToken as string, email };
  }

  const list = (token: string, query = '') =>
    request(app.getHttpServer())
      .get(`/api/v1/problem-reports${query}`)
      .set('Authorization', `Bearer ${token}`);

  const report = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/v1/problem-reports')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    const created = await createAuthTestApp({
      overrides: [
        { token: PLACE_REPOSITORY, value: places },
        {
          token: PROBLEM_REPORT_REPOSITORY,
          value: new InMemoryProblemReportRepository(
            new Map([
              ['p001', { name: 'Quán Một' }],
              ['p002', { name: 'Quán Hai' }],
            ]),
          ),
        },
      ],
    });

    app = created.app;
    close = created.close;
    mai = await register('mai-reports@example.com', 'Mai');
    minh = await register('minh-reports@example.com', 'Minh');
  });

  afterAll(async () => {
    await close();
  });

  it('PR-01: a member with no reports gets an empty list, not an error', async () => {
    const response = await list(mai.token);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items: [], total: 0 });
  });

  it('PR-02: each of the four categories is accepted and stored', async () => {
    for (const category of [
      'closed',
      'wrong-price',
      'too-far',
      'not-a-good-fit',
    ]) {
      const response = await report(mai.token, {
        placeId: 'p001',
        category,
        detail: `Vấn đề ${category}.`,
      });

      expect(response.status).toBe(201);
      expect(response.body.category).toBe(category);
      expect(response.body.placeId).toBe('p001');
      expect(response.body.placeName).toBe('Quán Một');
    }

    const read = await list(mai.token);

    expect(read.body.total).toBe(4);
  });

  it('PR-03: a report without a run id is stored with none', async () => {
    const response = await report(mai.token, {
      placeId: 'p002',
      category: 'closed',
      detail: 'Không có run.',
    });

    expect(response.status).toBe(201);
    expect(response.body.runId).toBeNull();
  });

  it('PR-04: a report with a run id keeps it, and the list filters by it', async () => {
    const response = await report(mai.token, {
      placeId: 'p002',
      category: 'wrong-price',
      detail: 'Từ một lượt chạy.',
      runId: 'run-e2e-1',
    });

    expect(response.status).toBe(201);
    expect(response.body.runId).toBe('run-e2e-1');

    const filtered = await list(mai.token, '?runId=run-e2e-1');

    expect(filtered.body.total).toBe(1);
    expect(filtered.body.items[0].runId).toBe('run-e2e-1');
  });

  it('PR-05: the list filters by category', async () => {
    const response = await list(mai.token, '?category=too-far');

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(1);
    expect(response.body.items[0].category).toBe('too-far');
  });

  it('PR-06: an unknown category is a 400', async () => {
    const response = await report(mai.token, {
      placeId: 'p001',
      category: 'haunted',
      detail: 'x',
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_CATEGORY');
  });

  it('PR-07: a missing or blank detail is a 400', async () => {
    const blank = await report(mai.token, {
      placeId: 'p001',
      category: 'closed',
      detail: '   ',
    });

    expect(blank.status).toBe(400);
    expect(blank.body.code).toBe('INVALID_DETAIL');

    const missing = await report(mai.token, {
      placeId: 'p001',
      category: 'closed',
    });

    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('INVALID_DETAIL');
  });

  it('PR-08: an over-long detail is a 400', async () => {
    const response = await report(mai.token, {
      placeId: 'p001',
      category: 'closed',
      detail: 'x'.repeat(1_001),
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_DETAIL');
  });

  it('PR-09: a malformed place id is a 400, an unknown one a 404', async () => {
    const malformed = await report(mai.token, {
      placeId: '',
      category: 'closed',
      detail: 'x',
    });

    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('INVALID_PLACE_ID');

    const unknown = await report(mai.token, {
      placeId: 'p-does-not-exist',
      category: 'closed',
      detail: 'x',
    });

    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('PLACE_NOT_FOUND');
  });

  it('PR-10: an unauthenticated submission is refused', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/problem-reports')
      .send({ placeId: 'p001', category: 'closed', detail: 'x' });

    expect(response.status).toBe(401);
  });

  it('PR-11: a member id in the body is refused, never used as the owner', async () => {
    const response = await report(mai.token, {
      placeId: 'p001',
      category: 'closed',
      detail: 'x',
      reporterId: minh.token,
      userId: 'someone-else',
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
  });

  it('PR-12: one member never sees another member reports', async () => {
    await report(minh.token, {
      placeId: 'p001',
      category: 'closed',
      detail: 'Của Minh.',
    });

    const minhList = await list(minh.token);
    const maiList = await list(mai.token);

    expect(minhList.body.total).toBe(1);
    expect(minhList.body.items[0].detail).toBe('Của Minh.');
    expect(
      maiList.body.items.some(
        (entry: { detail: string }) => entry.detail === 'Của Minh.',
      ),
    ).toBe(false);
  });

  it('PR-13: the same report twice is one row, answered 200 the second time', async () => {
    const body = {
      placeId: 'p001',
      category: 'too-far',
      detail: 'Trùng.',
      runId: 'run-dup',
    };

    const first = await report(minh.token, body);

    // The run id is the same, the category and place are the same: a repeat.
    const second = await report(minh.token, body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect((await list(minh.token, '?runId=run-dup')).body.total).toBe(1);
  });

  it('PR-14: a report persists across requests, as a reload would read it', async () => {
    const created = await report(minh.token, {
      placeId: 'p002',
      category: 'not-a-good-fit',
      detail: 'Cần đọc lại.',
    });

    const read = await list(minh.token, '?category=not-a-good-fit');

    expect(read.body.total).toBe(1);
    expect(read.body.items[0].id).toBe(created.body.id);
  });
});
