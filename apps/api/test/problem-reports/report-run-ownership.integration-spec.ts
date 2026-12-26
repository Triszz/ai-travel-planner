import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PlacesService } from '../../src/places/places.service.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { PrismaProblemReportRepository } from '../../src/problem-reports/prisma-problem-report.repository.js';
import { ProblemReportsService } from '../../src/problem-reports/problem-reports.service.js';
import { PrismaPlanningRunRepository } from '../../src/planning-runs/prisma-planning-run.repository.js';
import { InMemoryPlanningRunRepository } from '../../src/planning-runs/in-memory-planning-run.repository.js';
import type {
  TelemetryRead,
  TelemetryStore,
} from '../../src/observability/telemetry-store.js';

/**
 * T-A8 ownership condition verified against the REAL Prisma repositories and
 * PostgreSQL (T-A9). The service is the T-A8 production implementation; only
 * the place lookup and telemetry stream are fixtures, because this local
 * database has no place-menu import helper for a single test fixture.
 *
 * Skipped when `DATABASE_URL` is not set or unreachable. Every user created
 * here has an email starting with `it-ta9-` and is deleted in `afterAll`
 * (their problem reports and planning runs cascade). No other row is touched.
 */

const connectionString = process.env.DATABASE_URL;

async function createClient(): Promise<PrismaClient | null> {
  if (!connectionString) {
    return null;
  }

  try {
    const { createPrismaClient } =
      await import('../../src/places/repositories/prisma-client.js');
    const prisma = createPrismaClient(connectionString);

    await prisma.$queryRaw`SELECT 1`;

    return prisma;
  } catch {
    return null;
  }
}

const prisma = await createClient();

function buildPlace(id: string): PlaceWithMenu {
  return {
    id,
    name: `Place ${id}`,
    nameEn: null,
    category: 'cafe',
    categoryVi: 'Quán cà phê',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A test place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 0,
    priceLevel: 1,
    typicalDurationMin: 60,
    openingHours: null,
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [],
  };
}

describe.skipIf(prisma === null)(
  'problem report run ownership (PostgreSQL integration, T-A8/T-A9)',
  () => {
    const client = () => prisma as PrismaClient;
    let placeId: string;

    const users = new PrismaUserRepository(client);
    const runs = new PrismaPlanningRunRepository(client);
    const reports = new PrismaProblemReportRepository(client);
    let service: ProblemReportsService;
    const telemetry: TelemetryStore = {
      read: async (): Promise<TelemetryRead> => ({
        events: [],
        parseErrors: [],
        linesKept: 0,
        modifiedAt: '2026-12-21T00:00:00.000Z',
        error: null,
      }),
    };

    beforeAll(async () => {
      const places = await client().place.findMany({
        take: 1,
        orderBy: { id: 'asc' },
        select: { id: true, name: true },
      });

      if (places.length === 0) {
        throw new Error('the place dataset is not imported');
      }
      placeId = places[0].id;

      // The service's place lookup sees the same id that the database will
      // accept through ProblemReport_placeId_fkey.
      service = new ProblemReportsService({
        reports,
        places: new PlacesService(
          new InMemoryPlaceRepository([
            { ...buildPlace(placeId), name: places[0].name },
          ]),
        ),
        runs,
        telemetry,
      });
    });

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-ta9-' } },
        select: { id: true },
      });

      await client().user.deleteMany({
        where: { id: { in: created.map((user) => user.id) } },
      });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-ta9-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    const submit = (
      reporterId: string,
      runId: string | null,
      overrides: { readonly placeId?: string } = {},
    ) =>
      service.submit(reporterId, {
        placeId: overrides.placeId ?? placeId,
        category: 'closed',
        detail: 'Đóng cửa.',
        runId,
      });

    it('PIR-A: an owner can submit a report referencing their own PlanningRun', async () => {
      const owner = await newUser();
      const runId = `ta9-${randomUUID()}`;

      await runs.record({
        runId,
        ownerId: owner.id,
        groupId: null,
        createdAt: new Date(),
      });

      const result = await submit(owner.id, runId);

      expect(result.created).toBe(true);
      expect(result.report.runId).toBe(runId);
      expect(await reports.listByReporter(owner.id, { runId })).toHaveLength(1);
    });

    it('PIR-B: a fabricated runId is refused and inserts no report row', async () => {
      const owner = await newUser();
      const before = await client().problemReport.count({
        where: { reporterId: owner.id },
      });

      await expect(
        submit(owner.id, `ta9-fabricated-${randomUUID()}`),
      ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' });

      expect(
        await client().problemReport.count({ where: { reporterId: owner.id } }),
      ).toBe(before);
    });

    it('PIR-C: a cross-owner runId is refused and inserts no report row', async () => {
      const owner = await newUser();
      const other = await newUser();
      const runId = `ta9-${randomUUID()}`;

      await runs.record({
        runId,
        ownerId: owner.id,
        groupId: null,
        createdAt: new Date(),
      });
      const before = await client().problemReport.count({
        where: { reporterId: other.id },
      });

      await expect(submit(other.id, runId)).rejects.toMatchObject({
        status: 404,
        code: 'RUN_NOT_FOUND',
      });

      expect(
        await client().problemReport.count({ where: { reporterId: other.id } }),
      ).toBe(before);
      expect(await runs.isOwnedBy(runId, owner.id)).toBe(true);
      expect(await runs.isOwnedBy(runId, other.id)).toBe(false);
    });

    it('PIR-D: a null runId persists as null while place validation still applies', async () => {
      const owner = await newUser();

      const result = await submit(owner.id, null);

      expect(result.created).toBe(true);
      expect(result.report.runId).toBeNull();

      await expect(
        submit(owner.id, null, { placeId: 'p-ta9-does-not-exist' }),
      ).rejects.toMatchObject({ status: 404, code: 'PLACE_NOT_FOUND' });
      expect(
        await client().problemReport.count({ where: { reporterId: owner.id } }),
      ).toBe(1);
    });

    it('PIR-E: isOwnedBy returns true only for the recorded owner', async () => {
      const owner = await newUser();
      const other = await newUser();
      const runId = `ta9-${randomUUID()}`;

      await runs.record({
        runId,
        ownerId: owner.id,
        groupId: null,
        createdAt: new Date(),
      });

      expect(await runs.isOwnedBy(runId, owner.id)).toBe(true);
      expect(await runs.isOwnedBy(runId, other.id)).toBe(false);
      expect(
        await runs.isOwnedBy(`ta9-unknown-${randomUUID()}`, owner.id),
      ).toBe(false);
    });

    it('PIR-F: deleting the PlanningRun leaves an orphan report whose log read is refused', async () => {
      const owner = await newUser();
      const runId = `ta9-${randomUUID()}`;

      await runs.record({
        runId,
        ownerId: owner.id,
        groupId: null,
        createdAt: new Date(),
      });
      const result = await submit(owner.id, runId);
      await client().planningRun.delete({ where: { id: runId } });

      // No FK from ProblemReport.runId: the row survives (historical orphan).
      expect(
        await client().problemReport.count({ where: { id: result.report.id } }),
      ).toBe(1);
      await expect(
        service.runLog(owner.id, result.report.id),
      ).rejects.toMatchObject({ status: 404, code: 'RUN_LOG_NOT_FOUND' });
    });

    it('PIR-G: the in-memory repository agrees with Prisma on ownership', async () => {
      const memory = new InMemoryPlanningRunRepository();
      const runId = `ta9-${randomUUID()}`;

      await memory.record({
        runId,
        ownerId: 'member-a',
        groupId: null,
        createdAt: new Date(),
      });

      expect(await memory.isOwnedBy(runId, 'member-a')).toBe(true);
      expect(await memory.isOwnedBy(runId, 'member-b')).toBe(false);
    });
  },
);
