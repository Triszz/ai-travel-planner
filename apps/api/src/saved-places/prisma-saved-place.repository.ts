import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type {
  SavedPlaceEntry,
  SavedPlaceSummary,
} from './domain/saved-place.js';
import type { SavedPlaceRepository } from './saved-place.repository.js';

/**
 * The PostgreSQL implementation of the want-to-go list.
 *
 * The member is always a parameter, and every query filters on it, so a row of
 * another member is not reachable even with a guessed place id. The composite
 * primary key (userId, placeId) makes a repeated save a no-op instead of a
 * duplicate.
 */
export class PrismaSavedPlaceRepository implements SavedPlaceRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async list(userId: string): Promise<SavedPlaceSummary[]> {
    const rows = await this.clientSource().savedPlace.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { placeId: 'asc' }],
      include: {
        place: { select: { name: true, categoryVi: true, district: true } },
      },
    });

    return rows.map((row): SavedPlaceSummary => ({
      placeId: row.placeId,
      savedAt: row.createdAt.toISOString(),
      name: row.place.name,
      categoryVi: row.place.categoryVi,
      district: row.place.district,
    }));
  }

  async save(userId: string, placeId: string): Promise<SavedPlaceEntry> {
    // An existing entry keeps its original time: saving again is not "saved
    // now", and a list ordered by time must not reshuffle on a repeat click.
    const row = await this.clientSource().savedPlace.upsert({
      where: { userId_placeId: { userId, placeId } },
      create: { userId, placeId },
      update: {},
    });

    return { placeId: row.placeId, savedAt: row.createdAt.toISOString() };
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    // deleteMany, not delete: delete throws when nothing matches, and a
    // missing entry is an ordinary outcome (a double click, a stale tab).
    const { count } = await this.clientSource().savedPlace.deleteMany({
      where: { userId, placeId },
    });

    return count > 0;
  }

  async has(userId: string, placeId: string): Promise<boolean> {
    const row = await this.clientSource().savedPlace.findUnique({
      where: { userId_placeId: { userId, placeId } },
      select: { placeId: true },
    });

    return row !== null;
  }
}
