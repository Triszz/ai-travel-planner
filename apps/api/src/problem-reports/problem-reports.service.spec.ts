import { describe, expect, it } from 'vitest';

import { InMemoryPlaceRepository } from '../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import { PlacesService } from '../places/places.service.js';
import { InMemoryProblemReportRepository } from './in-memory-problem-report.repository.js';
import { ProblemReportsService } from './problem-reports.service.js';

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
  const reports = new InMemoryProblemReportRepository(
    new Map([['p001', { name: 'Quán Một' }]]),
  );

  return new ProblemReportsService({ reports, places });
}

describe('ProblemReportsService', () => {
  it('PS-01: an empty list is the empty state, not an error', async () => {
    expect(await build().list('member-1')).toEqual({ items: [], total: 0 });
  });

  it('PS-02: a report is stored with its place and read back for its reporter', async () => {
    const service = build();

    const result = await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Đóng cửa từ tuần trước.',
      runId: null,
    });

    expect(result.created).toBe(true);
    expect(result.report).toMatchObject({
      placeId: 'p001',
      placeName: 'Quán Một',
      category: 'closed',
      runId: null,
    });

    const list = await service.list('member-1');

    expect(list.total).toBe(1);
    expect(list.items[0]?.detail).toBe('Đóng cửa từ tuần trước.');
  });

  it('PS-03: an unknown place is a 404, not an unlinked report', async () => {
    const service = build();

    await expect(
      service.submit('member-1', {
        placeId: 'p-nope',
        category: 'closed',
        detail: 'x',
        runId: null,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'PLACE_NOT_FOUND' });

    expect(await service.list('member-1')).toEqual({ items: [], total: 0 });
  });

  it('PS-04: one member never sees another member report', async () => {
    const service = build();

    await service.submit('member-1', {
      placeId: 'p001',
      category: 'wrong-price',
      detail: 'Giá vé sai.',
      runId: null,
    });

    expect((await service.list('member-2')).total).toBe(0);
  });

  it('PS-05: the same report twice is one row, and says it was not created again', async () => {
    const service = build();
    const input = {
      placeId: 'p001',
      category: 'closed' as const,
      detail: 'Đóng cửa.',
      runId: 'run-1',
    };

    const first = await service.submit('member-1', input);
    const second = await service.submit('member-1', input);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.report.id).toBe(first.report.id);
    expect((await service.list('member-1')).total).toBe(1);
  });

  it('PS-06: the same category on the same place in a different run is a separate report', async () => {
    const service = build();

    await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Đóng cửa.',
      runId: 'run-1',
    });
    await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Đóng cửa.',
      runId: 'run-2',
    });

    expect((await service.list('member-1')).total).toBe(2);
  });

  it('PS-07: a report without a run is distinct from one with it', async () => {
    const service = build();

    await service.submit('member-1', {
      placeId: 'p001',
      category: 'too-far',
      detail: 'Xa.',
      runId: null,
    });
    await service.submit('member-1', {
      placeId: 'p001',
      category: 'too-far',
      detail: 'Xa.',
      runId: 'run-1',
    });

    expect((await service.list('member-1')).total).toBe(2);
  });

  it('PS-08: the run id is kept as given, and the list filters by it', async () => {
    const service = build();

    const stored = await service.submit('member-1', {
      placeId: 'p001',
      category: 'not-a-good-fit',
      detail: 'Không hợp.',
      runId: 'run-abc',
    });

    expect(stored.report.runId).toBe('run-abc');

    const filtered = await service.list('member-1', { runId: 'run-abc' });

    expect(filtered.total).toBe(1);
    expect((await service.list('member-1', { runId: 'run-other' })).total).toBe(
      0,
    );
  });

  it('PS-09: the list filters by category', async () => {
    const service = build();

    await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'a',
      runId: null,
    });
    await service.submit('member-1', {
      placeId: 'p001',
      category: 'wrong-price',
      detail: 'b',
      runId: null,
    });

    const closed = await service.list('member-1', { category: 'closed' });

    expect(closed.total).toBe(1);
    expect(closed.items[0]?.category).toBe('closed');
  });
});
