import { describe, expect, it, vi } from 'vitest';

import {
  InMemoryCheckInRepository,
  type KnownPlace,
} from '../../check-ins/in-memory-check-in.repository.js';
import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import { PrismaCheckInRepository } from '../../check-ins/prisma-check-in.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import type { PrismaClientSource } from '../../places/repositories/prisma-client.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import { InMemoryMemberProfileRepository } from '../../profile/in-memory-member-profile.repository.js';
import type { ModelProvider } from '../port/model-provider.js';
import { buildToolRegistry } from './agent.composition.js';

/**
 * T-A2 / B-F4-001: `get_profile` must return the member's persisted visited
 * places (check-ins), resolved through the request alias map and the
 * `CheckInRepository` abstraction — never a hard-coded empty list.
 *
 * These tests drive the real registry (`buildToolRegistry`) with real
 * in-memory group/check-in stores, so they reproduce the original defect:
 * before the fix the composition wired `findVisitedPlaces: async () => []`
 * and every member looked like they had visited nothing.
 */

const knownPlaces = new Map<string, KnownPlace>([
  [
    'p001',
    {
      name: 'Secret Museum Name',
      categoryVi: 'Bao tang',
      district: 'Quan 1',
      lat: 10.7,
      lon: 106.7,
    },
  ],
  [
    'p002',
    {
      name: 'Cafe Two Name',
      categoryVi: 'Ca phe',
      district: 'Quan 3',
      lat: 10.8,
      lon: 106.8,
    },
  ],
  [
    'p003',
    {
      name: 'Park Three Name',
      categoryVi: 'Cong vien',
      district: 'Quan 5',
    },
  ],
]);

const validator = {
  validate: async () => ({ scheduleStatus: 'valid', validation: {} }),
} as unknown as PlanValidator;

/** An increasing clock, so newest-first ordering is deterministic. */
function tickingClock(): () => Date {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

async function harness(
  checkIns: CheckInRepository,
  memberIds: readonly string[] = ['u1', 'u2'],
) {
  const groups = new InMemoryGroupStore();
  const created = await groups.create({
    name: 'Visited group',
    totalBudgetVnd: 5_000_000,
    ownerId: memberIds[0] ?? 'u1',
  });

  for (const userId of memberIds) {
    if (userId !== created.ownerId) {
      await groups.joinGroup(created.id, userId);
    }
  }

  const registry = buildToolRegistry(
    {
      places: new InMemoryPlaceRepository([]),
      groups,
      validator,
      model: {} as ModelProvider,
      referenceData: async () => ({ travelMatrix: null, weather: null }),
      now: () => Date.UTC(2026, 0, 1),
      checkIns,
      // T-A2-F2: supplied empty profile store so interests do not mask
      // the visited-place semantics under test.
      profiles: new InMemoryMemberProfileRepository(),
    },
    created.id,
  );

  return { registry, groupId: created.id };
}

describe('get_profile visited places (T-A2)', () => {
  it('VP-01: a member with persisted check-ins receives their place IDs', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await checkIns.checkIn('u1', 'p002');
    await checkIns.checkIn('u1', 'p001');

    const { registry, groupId } = await harness(checkIns);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result.ok).toBe(true);
    // Repository semantics: newest check-in first.
    expect(result.ok && result.data).toMatchObject({
      memberId: 'u1',
      visitedPlaceIds: ['p001', 'p002'],
    });
  });

  it('VP-02: a successful query with no check-ins is an honest empty list', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());

    const { registry, groupId } = await harness(checkIns);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { memberId: 'u1', visitedPlaceIds: [] },
    });
  });

  it('VP-03: member isolation — each member receives only their own visited places', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await checkIns.checkIn('u1', 'p001');
    await checkIns.checkIn('u2', 'p003');
    await checkIns.checkIn('u2', 'p002');

    const { registry, groupId } = await harness(checkIns);

    const mine = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );
    const theirs = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u2', groupId },
    );

    expect(mine.ok && mine.data).toMatchObject({
      memberId: 'u1',
      visitedPlaceIds: ['p001'],
    });
    expect(theirs.ok && theirs.data).toMatchObject({
      memberId: 'u2',
      visitedPlaceIds: ['p002', 'p003'],
    });
  });

  it('VP-04: the alias is resolved to the correct user ID before querying', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await checkIns.checkIn('u1', 'p001');
    await checkIns.checkIn('u2', 'p002');
    const listSpy = vi.spyOn(checkIns, 'list');

    const { registry, groupId } = await harness(checkIns);
    // Caller is u1; the other active member u2 is alias m1 in this request.
    const result = await registry.dispatch(
      'get_profile',
      { member: 'm1' },
      { userId: 'u1', groupId },
    );

    expect(result.ok && result.data).toMatchObject({
      memberId: 'u2',
      visitedPlaceIds: ['p002'],
    });
    expect(listSpy).toHaveBeenCalledWith('u2');
    expect(listSpy).not.toHaveBeenCalledWith('u1');
  });

  it('VP-05: an unknown or raw-id alias is NOT_AUTHORIZED and never queries another member', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await checkIns.checkIn('u2', 'p002');
    const listSpy = vi.spyOn(checkIns, 'list');

    const { registry, groupId } = await harness(checkIns);

    for (const member of ['m9', 'u2']) {
      const result = await registry.dispatch(
        'get_profile',
        { member },
        { userId: 'u1', groupId },
      );
      expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
    }

    expect(listSpy).not.toHaveBeenCalled();
  });

  it('VP-06: a repository failure is NO_DATA, distinguishable from a successful empty list', async () => {
    const failing: CheckInRepository = {
      list: async () => {
        throw new Error('db down');
      },
      checkIn: async () => {
        throw new Error('db down');
      },
      remove: async () => {
        throw new Error('db down');
      },
      has: async () => {
        throw new Error('db down');
      },
      find: async () => {
        throw new Error('db down');
      },
    };

    const { registry, groupId } = await harness(failing);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(JSON.stringify(result)).not.toContain('visitedPlaceIds');
  });

  it('VP-07: only stable place IDs are returned — no names, timestamps or user data', async () => {
    const checkIns = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await checkIns.checkIn('u1', 'p001');

    const { registry, groupId } = await harness(checkIns);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result.ok).toBe(true);
    const visited = result.ok
      ? (result.data as { visitedPlaceIds: readonly string[] }).visitedPlaceIds
      : null;
    expect(visited).toEqual(['p001']);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('Secret Museum Name');
    expect(serialized).not.toContain('checkedInAt');
    expect(serialized).not.toContain('@');
    expect(serialized).not.toContain('categoryVi');
  });

  it('VP-08: Prisma and in-memory repositories agree on member-filtered visited IDs', async () => {
    // In-memory side: the same query the composition performs.
    const memory = new InMemoryCheckInRepository(knownPlaces, tickingClock());
    await memory.checkIn('u2', 'p003');
    await memory.checkIn('u2', 'p001');

    // Prisma side: a fake client source records the query and returns rows
    // in the repository's documented order (newest first, placeId tie-break).
    let capturedWhere: unknown;
    let capturedOrderBy: unknown;
    const fakeClient = {
      checkIn: {
        findMany: async (args: { where: unknown; orderBy: unknown }) => {
          capturedWhere = args.where;
          capturedOrderBy = args.orderBy;
          return [
            {
              placeId: 'p001',
              createdAt: new Date(Date.UTC(2026, 0, 2)),
              place: {
                name: 'Secret Museum Name',
                categoryVi: 'Bao tang',
                district: 'Quan 1',
                lat: 10.7,
                lon: 106.7,
              },
            },
            {
              placeId: 'p003',
              createdAt: new Date(Date.UTC(2026, 0, 1)),
              place: {
                name: 'Park Three Name',
                categoryVi: 'Cong vien',
                district: 'Quan 5',
                lat: null,
                lon: null,
              },
            },
          ];
        },
      },
    };
    const prisma = new PrismaCheckInRepository(
      (() => fakeClient) as unknown as PrismaClientSource,
    );

    const [memRows, prismaRows] = await Promise.all([
      memory.list('u2'),
      prisma.list('u2'),
    ]);

    // Both implementations filter by the requested member and project to
    // the same place IDs in the same order.
    expect(capturedWhere).toEqual({ userId: 'u2' });
    expect(capturedOrderBy).toEqual([
      { createdAt: 'desc' },
      { placeId: 'asc' },
    ]);
    expect(prismaRows.map((row) => row.placeId)).toEqual(
      memRows.map((row) => row.placeId),
    );
    expect(prismaRows.map((row) => row.placeId)).toEqual(['p001', 'p003']);

    // And the composition projection (place IDs only) is identical for both.
    const project = (rows: readonly { placeId: string }[]) =>
      rows.map((row) => row.placeId);
    expect(project(prismaRows)).toEqual(project(memRows));
  });
});
