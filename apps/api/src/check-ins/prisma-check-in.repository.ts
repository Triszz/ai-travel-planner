import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type {
  CheckInEntry,
  CheckInSummary,
  PlaceReviewEntry,
  PlaceReviewSummary,
} from './domain/check-in.js';
import type {
  CheckInRepository,
  PlaceReviewRepository,
} from './check-in.repository.js';

/**
 * The PostgreSQL implementation of visits.
 *
 * The member is always a parameter and every query filters on it, so another
 * member's visit is unreachable even with a guessed place id. The composite
 * primary key (userId, placeId) makes a repeated check-in a no-op instead of a
 * duplicate visit.
 */
export class PrismaCheckInRepository implements CheckInRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async list(userId: string): Promise<CheckInSummary[]> {
    const rows = await this.clientSource().checkIn.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { placeId: 'asc' }],
      include: {
        place: {
          select: {
            name: true,
            categoryVi: true,
            district: true,
            lat: true,
            lon: true,
          },
        },
      },
    });

    return rows.map((row): CheckInSummary => ({
      placeId: row.placeId,
      checkedInAt: row.createdAt.toISOString(),
      name: row.place.name,
      categoryVi: row.place.categoryVi,
      district: row.place.district,
      lat: row.place.lat,
      lon: row.place.lon,
    }));
  }

  async checkIn(userId: string, placeId: string): Promise<CheckInEntry> {
    // An existing visit keeps its original time: checking in again is not
    // "arrived now", and the map must not reorder on a repeat click.
    const row = await this.clientSource().checkIn.upsert({
      where: { userId_placeId: { userId, placeId } },
      create: { userId, placeId },
      update: {},
    });

    return { placeId: row.placeId, checkedInAt: row.createdAt.toISOString() };
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    // deleteMany, not delete: delete throws when nothing matches, and a
    // missing visit is an ordinary outcome (a double click, a stale tab).
    const { count } = await this.clientSource().checkIn.deleteMany({
      where: { userId, placeId },
    });

    return count > 0;
  }

  async has(userId: string, placeId: string): Promise<boolean> {
    return (await this.find(userId, placeId)) !== null;
  }

  async find(userId: string, placeId: string): Promise<CheckInEntry | null> {
    const row = await this.clientSource().checkIn.findUnique({
      where: { userId_placeId: { userId, placeId } },
      select: { placeId: true, createdAt: true },
    });

    return row === null
      ? null
      : { placeId: row.placeId, checkedInAt: row.createdAt.toISOString() };
  }
}

/** The PostgreSQL implementation of private reviews. */
export class PrismaPlaceReviewRepository implements PlaceReviewRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async list(userId: string): Promise<PlaceReviewSummary[]> {
    const rows = await this.clientSource().placeReview.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { placeId: 'asc' }],
      include: {
        place: { select: { name: true, categoryVi: true, district: true } },
      },
    });

    return rows.map((row): PlaceReviewSummary => ({
      ...toReviewEntry(row),
      name: row.place.name,
      categoryVi: row.place.categoryVi,
      district: row.place.district,
    }));
  }

  async upsert(
    userId: string,
    placeId: string,
    rating: number,
  ): Promise<PlaceReviewEntry> {
    // One review per member per place: writing again edits it.
    const row = await this.clientSource().placeReview.upsert({
      where: { userId_placeId: { userId, placeId } },
      create: { userId, placeId, rating },
      update: { rating },
    });

    return toReviewEntry(row);
  }

  async find(
    userId: string,
    placeId: string,
  ): Promise<PlaceReviewEntry | null> {
    const row = await this.clientSource().placeReview.findUnique({
      where: { userId_placeId: { userId, placeId } },
    });

    return row === null ? null : toReviewEntry(row);
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    const { count } = await this.clientSource().placeReview.deleteMany({
      where: { userId, placeId },
    });

    return count > 0;
  }
}

function toReviewEntry(row: {
  placeId: string;
  rating: number;
  createdAt: Date;
  updatedAt: Date;
}): PlaceReviewEntry {
  return {
    placeId: row.placeId,
    rating: row.rating,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
