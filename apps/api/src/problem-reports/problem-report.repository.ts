export const PROBLEM_REPORT_REPOSITORY = Symbol('PROBLEM_REPORT_REPOSITORY');

import type {
  NewProblemReport,
  ProblemCategory,
  ProblemReportEntry,
} from './domain/problem-report.js';

/** The outcome of storing a report: the row, and whether it is new. */
export interface StoredProblemReport {
  readonly entry: ProblemReportEntry;
  /** False when an identical report already existed. */
  readonly created: boolean;
}

/** The optional filters of a member's own report list. */
export interface ProblemReportFilter {
  readonly category?: ProblemCategory;
  readonly runId?: string;
}

/**
 * Persistence of problem reports.
 *
 * Every read takes the reporter as an argument, because the caller is the only
 * source of identity: there is no "find any" method that could return another
 * member's reports.
 *
 * Creating is idempotent: the (reporter, place, category, run) key is unique,
 * so the same report sent twice is stored once and answers with the existing
 * row rather than an error or a duplicate.
 */
export interface ProblemReportRepository {
  /** One member's reports, newest first. */
  listByReporter(
    reporterId: string,
    filter?: ProblemReportFilter,
  ): Promise<ProblemReportEntry[]>;

  /** Stores the report, or returns the identical one already stored. */
  create(report: NewProblemReport): Promise<StoredProblemReport>;

  /**
   * One of the member's own reports, or null.
   *
   * The reporter is a required argument: a report id alone is not a capability,
   * so another member's report is as invisible here as an unknown id.
   */
  findById(
    reporterId: string,
    reportId: string,
  ): Promise<ProblemReportEntry | null>;
}
