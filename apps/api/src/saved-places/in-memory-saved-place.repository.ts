import type {
  SavedPlaceEntry,
  SavedPlaceSummary,
} from './domain/saved-place.js';
import type { SavedPlaceRepository } from './saved-place.repository.js';

/** A place as the in-memory store knows it, for the list summary. */
export interface KnownPlace {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
}

/**
 * The in-memory implementation, for unit and E2E harnesses.
 *
 * It keeps the same rules as the PostgreSQL one: one entry per (member,
 * place), a repeated save keeps the first time, and every read filters by the
 * member. A known place map supplies the summary fields; an unknown place id
 * is rejected by the service before it reaches here.
 */
export class InMemorySavedPlaceRepository implements SavedPlaceRepository {
  /** userId -> placeId -> saved time (ms). */
  private readonly byMember = new Map<string, Map<string, number>>();

  private clock = 0;

  constructor(private readonly places: ReadonlyMap<string, KnownPlace>) {}

  async list(userId: string): Promise<SavedPlaceSummary[]> {
    const entries = this.byMember.get(userId);

    if (entries === undefined) {
      return [];
    }

    return [...entries.entries()]
      .sort(([leftId, leftAt], [rightId, rightAt]) =>
        rightAt === leftAt ? leftId.localeCompare(rightId) : rightAt - leftAt,
      )
      .flatMap(([placeId, savedAt]): SavedPlaceSummary[] => {
        const place = this.places.get(placeId);

        // A place removed from the dataset is not shown rather than shown
        // half-empty; the foreign key makes this unreachable in PostgreSQL.
        if (place === undefined) {
          return [];
        }

        return [
          {
            placeId,
            savedAt: new Date(savedAt).toISOString(),
            name: place.name,
            categoryVi: place.categoryVi,
            district: place.district,
          },
        ];
      });
  }

  async save(userId: string, placeId: string): Promise<SavedPlaceEntry> {
    const entries = this.byMember.get(userId) ?? new Map<string, number>();
    const existing = entries.get(placeId);

    if (existing !== undefined) {
      return { placeId, savedAt: new Date(existing).toISOString() };
    }

    // A monotonic counter, not Date.now(): two saves in one test must be
    // ordered deterministically.
    const savedAt = ++this.clock;

    entries.set(placeId, savedAt);
    this.byMember.set(userId, entries);

    return { placeId, savedAt: new Date(savedAt).toISOString() };
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    return this.byMember.get(userId)?.delete(placeId) ?? false;
  }

  async has(userId: string, placeId: string): Promise<boolean> {
    return this.byMember.get(userId)?.has(placeId) ?? false;
  }
}
