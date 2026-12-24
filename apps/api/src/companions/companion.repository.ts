import type {
  CompanionBlockView,
  CompanionModerationView,
  CompanionReportCategory,
  CompanionReportView,
} from './domain/companion.js';

export const COMPANION_REPOSITORY = Symbol('COMPANION_REPOSITORY');

/** A member's public-ish companion row, as matching needs it. */
export interface CompanionMember {
  readonly userId: string;
  readonly displayName: string;
  readonly interests: readonly string[];
  readonly optedInAt: Date;
}

/** One report as stored, before a moderator's view decorates it. */
export interface StoredCompanionReport {
  readonly id: string;
  readonly reporterId: string;
  readonly reportedUserId: string;
  readonly category: CompanionReportCategory;
  readonly detail: string;
  readonly createdAt: Date;
}

/**
 * Persistence for Travel Companions.
 *
 * Every method takes the caller's id, because the caller is the only source of
 * identity. There is deliberately no method that reads or writes another
 * member's opt-in state, and none that returns a reporter to the member they
 * reported.
 *
 * `candidates` is the one read that sees other members, and it applies every
 * exclusion in the query itself (opt-in, self, block in both directions) so a
 * caller cannot forget one: it returns only rows that are already eligible.
 */
export interface CompanionRepository {
  /** Whether the member is opted in, with the stored time. */
  findOptIn(userId: string): Promise<Date | null>;

  /** Opts in, keeping the first time. Returns the stored time. */
  optIn(userId: string): Promise<Date>;

  /** Opts out. Returns whether a row existed. */
  optOut(userId: string): Promise<boolean>;

  /**
   * Every eligible member except the caller, with their interests.
   *
   * Eligible means: opted in, not the caller, and neither side blocked the
   * other.
   */
  candidates(userId: string): Promise<CompanionMember[]>;

  /** The display names of these members, keyed by id. Unknown ids are absent. */
  displayNames(userIds: readonly string[]): Promise<Map<string, string>>;

  /** Interests of these members, keyed by id. */
  interestsOf(userIds: readonly string[]): Promise<Map<string, string[]>>;

  /** Records a block. Returns false when it already existed. */
  block(blockerId: string, blockedId: string): Promise<boolean>;

  /** Removes a block. Returns whether one existed. */
  unblock(blockerId: string, blockedId: string): Promise<boolean>;

  /** Whether either member blocked the other. */
  isBlockedBetween(left: string, right: string): Promise<boolean>;

  /** The blocks this member made, newest first. */
  listBlocks(userId: string): Promise<CompanionBlockView[]>;

  /**
   * Stores a report. A repeated identical report returns the stored one with
   * `created: false` instead of adding a row.
   */
  report(input: {
    readonly reporterId: string;
    readonly reportedUserId: string;
    readonly category: CompanionReportCategory;
    readonly detail: string;
    readonly dedupeKey: string;
  }): Promise<{
    readonly report: CompanionReportView;
    readonly created: boolean;
  }>;

  /** The reports this member filed, newest first. */
  listOwnReports(userId: string): Promise<CompanionReportView[]>;

  /** Every stored report, for a moderator. */
  listForModeration(args: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<CompanionModerationView[]>;

  countForModeration(): Promise<number>;

  /** One stored report, or null. */
  findReport(reportId: string): Promise<StoredCompanionReport | null>;
}
