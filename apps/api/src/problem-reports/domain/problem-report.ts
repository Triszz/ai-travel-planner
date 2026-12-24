/**
 * The "report a problem" domain: what a member can report about a place.
 *
 * The brief (scope part 8) names exactly four kinds of problem on a stop:
 * closed, wrong price, too far, not a good fit. They are the whole vocabulary:
 * there is no free-form status, no severity and no moderation state, because
 * the sources describe none, and inventing them would be a workflow nobody
 * asked for.
 *
 * A report is a statement by one member about one place. It is not a review
 * (no score, no public text), and it does not change the place data: it is
 * evidence a human can act on.
 */

/** The four categories of the brief, in the brief's own order. */
export const PROBLEM_CATEGORIES = [
  'closed',
  'wrong-price',
  'too-far',
  'not-a-good-fit',
] as const;

export type ProblemCategory = (typeof PROBLEM_CATEGORIES)[number];

/** Whether a value is one of the four known categories. */
export function isProblemCategory(value: unknown): value is ProblemCategory {
  return (
    typeof value === 'string' &&
    (PROBLEM_CATEGORIES as readonly string[]).includes(value)
  );
}

/**
 * The longest detail a report may carry.
 *
 * A report is a sentence about a place, not a document. The cap keeps a row
 * small and stops a client from using the field as storage.
 */
export const MAX_DETAIL_LENGTH = 1_000;

/** One stored report, as its reporter may read it back. */
export interface ProblemReportEntry {
  readonly id: string;
  readonly placeId: string;
  /** Read from `Place` by joining, never copied into the report row. */
  readonly placeName: string;
  readonly category: ProblemCategory;
  readonly detail: string;
  /** The agent run it came from, or null when it was reported outside one. */
  readonly runId: string | null;
  /** ISO 8601, when it was reported. */
  readonly createdAt: string;
}

/** What the list returns: the entries and how many there are. */
export interface ProblemReportList {
  readonly items: readonly ProblemReportEntry[];
  readonly total: number;
}

/** What a report needs before it is stored. */
export interface NewProblemReport {
  readonly reporterId: string;
  readonly placeId: string;
  readonly category: ProblemCategory;
  readonly detail: string;
  readonly runId: string | null;
}

/**
 * The idempotency key of a report: one row per (member, place, category, run).
 *
 * It is built in the domain so both repositories agree on what "the same
 * report" means, and so a repeat is a database-level collision rather than a
 * read-then-write race in the application.
 */
export function dedupeKeyOf(report: {
  readonly reporterId: string;
  readonly placeId: string;
  readonly category: ProblemCategory;
  readonly runId: string | null;
}): string {
  return [
    report.reporterId,
    report.placeId,
    report.category,
    report.runId ?? '-',
  ].join(':');
}
