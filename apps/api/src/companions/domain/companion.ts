/**
 * Travel Companions: the domain of opt-in matching, blocking and reporting.
 *
 * Three facts are modelled, and each is a separate concern:
 *
 * - **Opt-in.** Being discoverable is an explicit choice. The default is out,
 *   and a member is only ever in a candidate list because they opted in.
 * - **Block.** A block is one-directional to create and two-directional in
 *   effect: neither member is matched or shown to the other afterwards.
 * - **Report.** A report is private. The reporter is never revealed to the
 *   member they reported; only a moderator reads both sides.
 *
 * The match score is deterministic and explainable (see `matchScore`), not a
 * model output: it is arithmetic over the interest vocabulary the place dataset
 * and the profile API already share. Nothing here reads a name, an email or a
 * credential, so a score can never leak one.
 */

/** Why a member reported another. The vocabulary is closed and validated. */
export const COMPANION_REPORT_CATEGORIES = [
  'harassment',
  'spam',
  'impersonation',
  'inappropriate',
  'other',
] as const;

export type CompanionReportCategory =
  (typeof COMPANION_REPORT_CATEGORIES)[number];

export function isCompanionReportCategory(
  value: unknown,
): value is CompanionReportCategory {
  return (
    typeof value === 'string' &&
    (COMPANION_REPORT_CATEGORIES as readonly string[]).includes(value)
  );
}

/** The longest report detail a member may write. */
export const MAX_COMPANION_REPORT_DETAIL = 500;

/** The default number of candidates one page returns. */
export const COMPANION_PAGE_LIMIT = 20;
export const MAX_COMPANION_PAGE_LIMIT = 50;

/** The caller's own opt-in state, as the UI shows it. */
export interface CompanionStateView {
  readonly optedIn: boolean;
  /** ISO 8601 when they opted in, or null. */
  readonly optedInAt: string | null;
}

/**
 * One candidate, with the score and the reason for it.
 *
 * `userId` and `displayName` are what the member needs to act (block, report)
 * and what any social list already shows. An email, an account type or an
 * interest they did not share is never included.
 */
export interface CompanionCandidateView {
  readonly userId: string;
  readonly displayName: string;
  /** 0-100, deterministic. */
  readonly score: number;
  /** The interests both members listed, in vocabulary order. */
  readonly sharedInterests: readonly string[];
  /** One sentence a member can read, built from the shared interests only. */
  readonly explanation: string;
}

export interface CompanionCandidateList {
  readonly items: readonly CompanionCandidateView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

/** One block, as the member who made it sees it. */
export interface CompanionBlockView {
  readonly userId: string;
  readonly displayName: string;
  readonly createdAt: string;
}

/** One report, as its reporter sees it. */
export interface CompanionReportView {
  readonly id: string;
  readonly reportedUserId: string;
  readonly category: CompanionReportCategory;
  readonly detail: string;
  readonly createdAt: string;
}

/** One report, as a moderator sees it (both sides, no email). */
export interface CompanionModerationView extends CompanionReportView {
  readonly reporterId: string;
  readonly reporterDisplayName: string;
  readonly reportedDisplayName: string;
}

/**
 * The match score of two interest sets, and why.
 *
 * The score is the Jaccard index of the two sets, as a whole percentage:
 * `shared / union * 100`. It is chosen because it is bounded, symmetric, and
 * has an obvious reading: 100 means the same interests, 0 means nothing in
 * common. Two members who listed nothing score 0 rather than 100, because an
 * empty profile says nothing about compatibility.
 *
 * It is deliberately not a model call. The input would be interests only, so a
 * model could add nothing but variance and cost, and this score is
 * reproducible: the same two profiles always give the same number.
 */
export function matchScore(
  mine: readonly string[],
  theirs: readonly string[],
): { readonly score: number; readonly shared: readonly string[] } {
  const mineSet = new Set(mine);
  const theirsSet = new Set(theirs);
  const shared = [...mineSet].filter((interest) => theirsSet.has(interest));
  const union = new Set([...mineSet, ...theirsSet]).size;

  if (union === 0) {
    return { score: 0, shared: [] };
  }

  return {
    score: Math.round((shared.length / union) * 100),
    shared,
  };
}

/**
 * The sentence shown next to a score.
 *
 * It names only interests both members already listed, so it can repeat nothing
 * private. With no shared interest it says so plainly instead of inventing a
 * reason.
 */
export function matchExplanation(shared: readonly string[]): string {
  if (shared.length === 0) {
    return 'No shared interests yet.';
  }

  return `You both like ${shared.join(', ')}.`;
}
