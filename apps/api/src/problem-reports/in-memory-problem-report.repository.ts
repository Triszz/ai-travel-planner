import { randomUUID } from 'node:crypto';

import {
  dedupeKeyOf,
  type NewProblemReport,
  type ProblemReportEntry,
} from './domain/problem-report.js';
import type {
  ProblemReportFilter,
  ProblemReportRepository,
  StoredProblemReport,
} from './problem-report.repository.js';

/** A place as the in-memory store knows it, for the joined name. */
export interface KnownPlaceName {
  readonly name: string;
}

/**
 * The in-memory implementation, for unit and E2E harnesses.
 *
 * It keeps the same rules as the PostgreSQL one: one row per dedupe key, a
 * repeat returns the first row unchanged, and every read filters by the
 * reporter. A known place map supplies the joined name; an unknown place id is
 * rejected by the service before it reaches here.
 */
export class InMemoryProblemReportRepository implements ProblemReportRepository {
  private readonly rows: (ProblemReportEntry & {
    readonly reporterId: string;
    readonly dedupeKey: string;
  })[] = [];

  // A monotonic counter, not Date.now(): two reports in one test must be
  // ordered deterministically.
  private clock = 0;

  constructor(private readonly places: ReadonlyMap<string, KnownPlaceName>) {}

  async listByReporter(
    reporterId: string,
    filter: ProblemReportFilter = {},
  ): Promise<ProblemReportEntry[]> {
    return this.rows
      .filter((row) => row.reporterId === reporterId)
      .filter(
        (row) =>
          filter.category === undefined || row.category === filter.category,
      )
      .filter((row) => filter.runId === undefined || row.runId === filter.runId)
      .sort((left, right) =>
        right.createdAt === left.createdAt
          ? left.id.localeCompare(right.id)
          : right.createdAt.localeCompare(left.createdAt),
      )
      .map(
        ({ id, placeId, placeName, category, detail, runId, createdAt }) => ({
          id,
          placeId,
          placeName,
          category,
          detail,
          runId,
          createdAt,
        }),
      );
  }

  async create(report: NewProblemReport): Promise<StoredProblemReport> {
    const dedupeKey = dedupeKeyOf(report);
    const existing = this.rows.find((row) => row.dedupeKey === dedupeKey);

    if (existing !== undefined) {
      return {
        entry: {
          id: existing.id,
          placeId: existing.placeId,
          placeName: existing.placeName,
          category: existing.category,
          detail: existing.detail,
          runId: existing.runId,
          createdAt: existing.createdAt,
        },
        created: false,
      };
    }

    const place = this.places.get(report.placeId);

    if (place === undefined) {
      throw new Error(`Unknown place ${report.placeId}`);
    }

    const entry: ProblemReportEntry = {
      id: randomUUID(),
      placeId: report.placeId,
      placeName: place.name,
      category: report.category,
      detail: report.detail,
      runId: report.runId,
      createdAt: new Date(++this.clock).toISOString(),
    };

    this.rows.push({ ...entry, reporterId: report.reporterId, dedupeKey });

    return { entry, created: true };
  }

  async findById(
    reporterId: string,
    reportId: string,
  ): Promise<ProblemReportEntry | null> {
    const row = this.rows.find(
      (candidate) =>
        candidate.id === reportId && candidate.reporterId === reporterId,
    );

    if (row === undefined) {
      return null;
    }

    const { id, placeId, placeName, category, detail, runId, createdAt } = row;

    return { id, placeId, placeName, category, detail, runId, createdAt };
  }
}
