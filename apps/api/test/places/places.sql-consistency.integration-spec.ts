import { describe, expect, it } from 'vitest';

import { isOpenAt, WEEKDAYS } from '../../src/places/domain/opening-hours.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createPrismaClient } from '../../src/places/repositories/prisma-client.js';
import { toDomainPlace } from '../../src/places/repositories/prisma-place.repository.js';

/**
 * The consistency test between the SQL pre-filter and the domain rule.
 *
 * The SQL condition narrows the candidates before the domain layer decides.
 * It MUST be a superset: it may return a place that turns out to be closed,
 * but it must never drop a place that is genuinely open.
 *
 * The test is skipped when the database is not reachable.
 */

const connectionString = process.env.DATABASE_URL;

async function isDatabaseReachable(): Promise<boolean> {
  if (!connectionString) {
    return false;
  }

  try {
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

describe.skipIf(!reachable)('SQL pre-filter consistency', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createPrismaClient(connectionString as string);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('never drops a place that the domain rule considers open', async () => {
    const rows = await prisma.place.findMany({
      include: { openingPeriods: true, menuItems: true },
    });

    const places = rows.map((row) => toDomainPlace(row));

    // Every weekday and a spread of times, including the boundaries.
    const minutes = [0, 1, 59, 60, 599, 600, 720, 1020, 1200, 1380, 1439];

    for (const weekday of WEEKDAYS) {
      const weekdayNumber = WEEKDAYS.indexOf(weekday);
      const previousWeekday = (weekdayNumber + 6) % 7;

      for (const minute of minutes) {
        const candidates = await prisma.place.findMany({
          where: {
            ticketPriceVnd: { gte: 0 },
            priceLevel: { gte: 1, lte: 4 },
            openingPeriods: { some: {} },
            menuItems: { some: {} },
            OR: [
              {
                openingPeriods: {
                  some: {
                    weekday: weekdayNumber,
                    startMinute: { lte: minute },
                  },
                },
              },
              {
                openingPeriods: {
                  some: {
                    weekday: previousWeekday,
                    endMinute: { gt: 1440 + minute },
                  },
                },
              },
            ],
          },
          include: { openingPeriods: true, menuItems: true },
        });

        const candidateIds = new Set(candidates.map((row) => row.id));

        for (const place of places) {
          if (place.openingHours === null) {
            continue;
          }

          if (!isOpenAt(place.openingHours, weekdayNumber, minute)) {
            continue;
          }

          expect(
            candidateIds.has(place.id),
            `place ${place.id} is open on ${weekday} at ${minute} but was filtered out by SQL`,
          ).toBe(true);
        }
      }
    }
  });
});
