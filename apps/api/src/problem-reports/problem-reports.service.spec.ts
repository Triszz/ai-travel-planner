import { describe, expect, it } from 'vitest';

import { InMemoryPlaceRepository } from '../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import { PlacesService } from '../places/places.service.js';
import { InMemoryPlanningRunRepository } from '../planning-runs/in-memory-planning-run.repository.js';
import type {
  TelemetryRead,
  TelemetryStore,
} from '../observability/telemetry-store.js';
import type { MetricEvent } from '../observability/metrics.js';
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

/** A telemetry store over a fixed event list, as the run-log reader sees it. */
function telemetryOf(events: readonly MetricEvent[]): TelemetryStore {
  const read: TelemetryRead = {
    events,
    parseErrors: [],
    linesKept: events.length,
    modifiedAt: '2026-12-21T00:00:00.000Z',
    error: null,
  };

  return { read: async () => read };
}

function event(
  name: string,
  runId: string,
  overrides: Partial<MetricEvent> = {},
): MetricEvent {
  return {
    timestamp: '2026-12-21T00:00:01.000Z',
    eventName: name,
    runId,
    attributes: {},
    ...overrides,
  };
}

async function recordRun(
  runs: InMemoryPlanningRunRepository,
  runId: string,
  ownerId = 'member-1',
) {
  await runs.record({ runId, ownerId, groupId: null, createdAt: new Date() });
}

function build(options: { readonly events?: readonly MetricEvent[] } = {}) {
  const places = new PlacesService(new InMemoryPlaceRepository([place]));
  const reports = new InMemoryProblemReportRepository(
    new Map([['p001', { name: 'Quán Một' }]]),
  );
  const runs = new InMemoryPlanningRunRepository();

  return {
    service: new ProblemReportsService({
      reports,
      places,
      runs,
      telemetry: telemetryOf(options.events ?? []),
    }),
    runs,
  };
}

describe('ProblemReportsService', () => {
  it('PS-01: an empty list is the empty state, not an error', async () => {
    expect(await build().service.list('member-1')).toEqual({
      items: [],
      total: 0,
    });
  });

  it('PS-02: a report is stored with its place and read back for its reporter', async () => {
    const service = build().service;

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
    const service = build().service;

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
    const service = build().service;

    await service.submit('member-1', {
      placeId: 'p001',
      category: 'wrong-price',
      detail: 'Giá vé sai.',
      runId: null,
    });

    expect((await service.list('member-2')).total).toBe(0);
  });

  it('PS-05: the same report twice is one row, and says it was not created again', async () => {
    const { service, runs } = build();
    await recordRun(runs, 'run-1');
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
    const { service, runs } = build();
    await recordRun(runs, 'run-1');
    await recordRun(runs, 'run-2');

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
    const { service, runs } = build();
    await recordRun(runs, 'run-1');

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

  it('PS-08: a verified owned run id is kept, and the list filters by it', async () => {
    const { service, runs } = build();
    await recordRun(runs, 'run-abc');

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
    const service = build().service;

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

  it('PS-10: the run log of a report without a run id is not found', async () => {
    const { service } = build();
    const report = await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Từ trang địa điểm.',
      runId: null,
    });

    await expect(
      service.runLog('member-1', report.report.id),
    ).rejects.toMatchObject({ status: 404, code: 'RUN_LOG_NOT_FOUND' });
  });

  it('PS-11: the owner reads the safe log of their own run', async () => {
    const { service, runs } = build({
      events: [
        event('run.started', 'run-1'),
        event('tool.call', 'run-1', { attributes: { tool: 'search_places' } }),
        event('run.completed', 'run-1', { durationMs: 1_000 }),
        event('tool.call', 'run-other', {
          attributes: { tool: 'get_weather' },
        }),
      ],
    });

    await runs.record({
      runId: 'run-1',
      ownerId: 'member-1',
      groupId: null,
      createdAt: new Date(),
    });

    const report = await service.submit('member-1', {
      placeId: 'p001',
      category: 'too-far',
      detail: 'Từ một lượt chạy.',
      runId: 'run-1',
    });

    const view = await service.runLog('member-1', report.report.id);

    expect(view.runId).toBe('run-1');
    expect(view.terminalOutcome).toBe('run.completed');
    expect(view.durationMs).toBe(1_000);
    // Only this run's events: the other run's tool call is not here.
    expect(view.steps).toHaveLength(3);
    expect(view.steps.map((step) => step.eventName)).toEqual([
      'run.started',
      'tool.call',
      'run.completed',
    ]);
  });

  it('PS-12: another member cannot read the report, and cannot tell it exists', async () => {
    const { service, runs } = build({
      events: [event('run.started', 'run-1')],
    });

    await runs.record({
      runId: 'run-1',
      ownerId: 'member-1',
      groupId: null,
      createdAt: new Date(),
    });

    const report = await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Riêng tư.',
      runId: 'run-1',
    });

    const stranger = service.runLog('member-2', report.report.id);
    const unknown = service.runLog('member-2', 'no-such-report');

    // The same answer for both: nothing is learned about another's report.
    await expect(stranger).rejects.toMatchObject({
      status: 404,
      code: 'REPORT_NOT_FOUND',
    });
    await expect(unknown).rejects.toMatchObject({
      status: 404,
      code: 'REPORT_NOT_FOUND',
    });
  });

  it('PS-13: a run the member does not own is refused, even from their own report', async () => {
    const { service, runs } = build({
      events: [event('run.started', 'run-2')],
    });

    await runs.record({
      runId: 'run-2',
      ownerId: 'member-2',
      groupId: null,
      createdAt: new Date(),
    });

    // T-A8: the association itself is refused at submit; nothing persists.
    await expect(
      service.submit('member-1', {
        placeId: 'p001',
        category: 'closed',
        detail: 'Trỏ tới run của người khác.',
        runId: 'run-2',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' });
    expect((await service.list('member-1')).total).toBe(0);
  });

  it('PS-14: an unrecorded run id is refused like one owned by someone else', async () => {
    const { service } = build();

    await expect(
      service.submit('member-1', {
        placeId: 'p001',
        category: 'closed',
        detail: 'Run không tồn tại.',
        runId: 'run-never-recorded',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' });
    expect((await service.list('member-1')).total).toBe(0);
  });

  it('PS-15: the safe view carries no prompt, model output or member identity', async () => {
    const { service, runs } = build({
      events: [
        event('run.started', 'run-1'),
        event('model.call.succeeded', 'run-1', {
          attributes: { model: 'fake-model', promptTokens: 12 },
        }),
        event('run.completed', 'run-1', { durationMs: 5 }),
      ],
    });

    await runs.record({
      runId: 'run-1',
      ownerId: 'member-1',
      groupId: null,
      createdAt: new Date(),
    });

    const report = await service.submit('member-1', {
      placeId: 'p001',
      category: 'closed',
      detail: 'Kiểm tra dữ liệu an toàn.',
      runId: 'run-1',
    });

    const serialized = JSON.stringify(
      await service.runLog('member-1', report.report.id),
    );

    // No identity, no prompt text, no raw attribute bag.
    expect(serialized).not.toContain('member-1');
    expect(serialized).not.toContain('@example.com');
    expect(serialized).not.toContain('promptTokens');
    expect(serialized).not.toContain('attributes');
    expect(serialized).not.toContain('Kiểm tra dữ liệu an toàn.');
  });

  it('PS-16/T-A8: a fabricated run id is refused at submit and persists nothing', async () => {
    const { service } = build();

    await expect(
      service.submit('member-1', {
        placeId: 'p001',
        category: 'closed',
        detail: 'Run bịa.',
        runId: 'run-fabricated',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' });
    expect((await service.list('member-1')).total).toBe(0);
  });
});
