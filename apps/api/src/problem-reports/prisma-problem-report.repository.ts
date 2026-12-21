import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import {
  dedupeKeyOf,
  isProblemCategory,
  type NewProblemReport,
  type ProblemCategory,
  type ProblemReportEntry,
} from './domain/problem-report.js';
import type {
  ProblemReportFilter,
  ProblemReportRepository,
  StoredProblemReport,
} from './problem-report.repository.js';

/** A stored category outside the four known values is corrupt data. */
function categoryOf(value: string): ProblemCategory {
  if (!isProblemCategory(value)) {
    throw new Error(
      `Unexpected problem report category in the database: ${value}`,
    );
  }

  return value;
}

/** Prisma's code for a unique constraint violation. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

interface ReportRow {
  readonly id: string;
  readonly placeId: string;
  readonly category: string;
  readonly detail: string;
  readonly runId: string | null;
  readonly createdAt: Date;
  readonly place: { readonly name: string };
}

function toEntry(row: ReportRow): ProblemReportEntry {
  return {
    id: row.id,
    placeId: row.placeId,
    placeName: row.place.name,
    category: categoryOf(row.category),
    detail: row.detail,
    runId: row.runId,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The PostgreSQL implementation of problem reports.
 *
 * The reporter is always a parameter and every query filters on it, so a row
 * of another member is not reachable even with a guessed place id. The unique
 * dedupe key turns a repeated submission into one row.
 *
 * The place's name is joined from `Place` rather than copied into the report,
 * so a renamed place reads correctly and no place data is duplicated.
 */
export class PrismaProblemReportRepository implements ProblemReportRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async listByReporter(
    reporterId: string,
    filter: ProblemReportFilter = {},
  ): Promise<ProblemReportEntry[]> {
    const rows = await this.clientSource().problemReport.findMany({
      where: {
        reporterId,
        ...(filter.category === undefined ? {} : { category: filter.category }),
        ...(filter.runId === undefined ? {} : { runId: filter.runId }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: { place: { select: { name: true } } },
    });

    return rows.map(toEntry);
  }

  async create(report: NewProblemReport): Promise<StoredProblemReport> {
    const dedupeKey = dedupeKeyOf(report);
    const include = { place: { select: { name: true } } } as const;

    try {
      const row = await this.clientSource().problemReport.create({
        data: {
          reporterId: report.reporterId,
          placeId: report.placeId,
          category: report.category,
          detail: report.detail,
          runId: report.runId,
          dedupeKey,
        },
        include,
      });

      return { entry: toEntry(row), created: true };
    } catch (error) {
      // The database, not a read-then-write in the application, decides a
      // duplicate: a concurrent repeat loses on the unique index here.
      if (!isUniqueViolation(error)) {
        throw error;
      }

      const existing = await this.clientSource().problemReport.findUnique({
        where: { dedupeKey },
        include,
      });

      if (existing === null) {
        throw error;
      }

      return { entry: toEntry(existing), created: false };
    }
  }

  async findById(
    reporterId: string,
    reportId: string,
  ): Promise<ProblemReportEntry | null> {
    // Both conditions in one query: a report of another member is not found,
    // exactly like an id that does not exist.
    const row = await this.clientSource().problemReport.findFirst({
      where: { id: reportId, reporterId },
      include: { place: { select: { name: true } } },
    });

    return row === null ? null : toEntry(row);
  }
}
