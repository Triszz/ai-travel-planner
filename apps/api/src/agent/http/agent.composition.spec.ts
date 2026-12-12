import { describe, expect, it } from 'vitest';

import { scheduleToStops, stopsToSchedule } from './agent.composition.js';

describe('agent composition: stop/schedule mapping', () => {
  const stops = [
    {
      date: '2026-12-14',
      place: 'p001',
      start: '09:00',
      end: '10:30',
      items: [
        { item: 'p001-m1', qty: 2, for: ['u1', 'u2'] },
        { item: 'p001-m2', qty: 1, for: null },
      ],
    },
  ];

  it('C-01: maps a stop list to the backend schedule shape', () => {
    const schedule = stopsToSchedule(stops, ['u1', 'u2']);

    expect(schedule.days[0]?.date).toBe('2026-12-14');
    expect(schedule.days[0]?.stops[0]?.placeId).toBe('p001');
    expect(schedule.days[0]?.stops[0]?.startAt).toBe(
      '2026-12-14T09:00:00+07:00',
    );
    expect(schedule.days[0]?.stops[0]?.selectedItems[0]).toEqual({
      itemId: 'p001-m1',
      quantity: 2,
      memberIds: ['u1', 'u2'],
    });
  });

  it('C-02: an item without members defaults to the group members', () => {
    const schedule = stopsToSchedule(stops, ['u1', 'u2']);

    expect(schedule.days[0]?.stops[0]?.selectedItems[1]?.memberIds).toEqual([
      'u1',
      'u2',
    ]);
  });

  it('C-03: the mapping round-trips without losing a stop', () => {
    const back = scheduleToStops(stopsToSchedule(stops, ['u1', 'u2']));

    expect(back).toEqual([
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '10:30',
        items: [
          { item: 'p001-m1', qty: 2, for: ['u1', 'u2'] },
          { item: 'p001-m2', qty: 1, for: ['u1', 'u2'] },
        ],
      },
    ]);
  });
});
