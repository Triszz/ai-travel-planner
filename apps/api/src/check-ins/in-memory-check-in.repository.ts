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

/** A place summary the in-memory stores need to render a list entry. */
export interface KnownPlace {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
  readonly lat?: number;
  readonly lon?: number;
}

/**
 * The in-memory visit store, for unit and HTTP tests.
 *
 * It keeps the same contracts as the Prisma one: one visit per (member,
 * place), the first time kept, and every read filtered by the member.
 */
export class InMemoryCheckInRepository implements CheckInRepository {
  private readonly visits = new Map<string, Map<string, Date>>();

  constructor(
    private readonly places: Map<string, KnownPlace> = new Map(),
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(userId: string): Promise<CheckInSummary[]> {
    const mine = this.visits.get(userId) ?? new Map<string, Date>();

    return [...mine.entries()]
      .sort(([aId, aAt], [bId, bAt]) =>
        aAt.getTime() === bAt.getTime()
          ? aId.localeCompare(bId)
          : bAt.getTime() - aAt.getTime(),
      )
      .map(([placeId, at]): CheckInSummary => {
        const place = this.places.get(placeId);

        return {
          placeId,
          checkedInAt: at.toISOString(),
          name: place?.name ?? placeId,
          categoryVi: place?.categoryVi ?? '',
          district: place?.district ?? '',
          lat: place?.lat ?? null,
          lon: place?.lon ?? null,
        };
      });
  }

  async checkIn(userId: string, placeId: string): Promise<CheckInEntry> {
    const mine = this.visits.get(userId) ?? new Map<string, Date>();
    this.visits.set(userId, mine);

    if (!mine.has(placeId)) {
      mine.set(placeId, this.clock());
    }

    return { placeId, checkedInAt: mine.get(placeId)!.toISOString() };
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    return this.visits.get(userId)?.delete(placeId) ?? false;
  }

  async has(userId: string, placeId: string): Promise<boolean> {
    return this.visits.get(userId)?.has(placeId) ?? false;
  }

  async find(userId: string, placeId: string): Promise<CheckInEntry | null> {
    const at = this.visits.get(userId)?.get(placeId);

    return at === undefined ? null : { placeId, checkedInAt: at.toISOString() };
  }
}

/** The in-memory review store, with the same private-per-member contract. */
export class InMemoryPlaceReviewRepository implements PlaceReviewRepository {
  private readonly reviews = new Map<
    string,
    Map<string, { rating: number; createdAt: Date; updatedAt: Date }>
  >();

  constructor(
    private readonly places: Map<string, KnownPlace> = new Map(),
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(userId: string): Promise<PlaceReviewSummary[]> {
    const mine = this.reviews.get(userId) ?? new Map();

    return [...mine.entries()]
      .sort(([aId, a], [bId, b]) =>
        a.updatedAt.getTime() === b.updatedAt.getTime()
          ? aId.localeCompare(bId)
          : b.updatedAt.getTime() - a.updatedAt.getTime(),
      )
      .map(([placeId, review]): PlaceReviewSummary => {
        const place = this.places.get(placeId);

        return {
          placeId,
          rating: review.rating,
          createdAt: review.createdAt.toISOString(),
          updatedAt: review.updatedAt.toISOString(),
          name: place?.name ?? placeId,
          categoryVi: place?.categoryVi ?? '',
          district: place?.district ?? '',
        };
      });
  }

  async upsert(
    userId: string,
    placeId: string,
    rating: number,
  ): Promise<PlaceReviewEntry> {
    const mine = this.reviews.get(userId) ?? new Map();
    this.reviews.set(userId, mine);

    const existing = mine.get(placeId);
    const now = this.clock();
    const review =
      existing === undefined
        ? { rating, createdAt: now, updatedAt: now }
        : { ...existing, rating, updatedAt: now };

    mine.set(placeId, review);

    return {
      placeId,
      rating: review.rating,
      createdAt: review.createdAt.toISOString(),
      updatedAt: review.updatedAt.toISOString(),
    };
  }

  async find(
    userId: string,
    placeId: string,
  ): Promise<PlaceReviewEntry | null> {
    const review = this.reviews.get(userId)?.get(placeId);

    return review === undefined
      ? null
      : {
          placeId,
          rating: review.rating,
          createdAt: review.createdAt.toISOString(),
          updatedAt: review.updatedAt.toISOString(),
        };
  }

  async remove(userId: string, placeId: string): Promise<boolean> {
    return this.reviews.get(userId)?.delete(placeId) ?? false;
  }
}
