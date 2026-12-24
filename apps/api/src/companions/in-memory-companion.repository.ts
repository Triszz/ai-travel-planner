import { randomUUID } from 'node:crypto';

import type {
  CompanionBlockView,
  CompanionModerationView,
  CompanionReportCategory,
  CompanionReportView,
} from './domain/companion.js';
import type {
  CompanionMember,
  CompanionRepository,
  StoredCompanionReport,
} from './companion.repository.js';

/** A member the in-memory store knows: what matching and names need. */
export interface KnownCompanionMember {
  readonly displayName: string;
  readonly interests: readonly string[];
}

/**
 * The in-memory companion store, for unit and HTTP tests.
 *
 * It keeps the same contracts as the Prisma one, including the ones that
 * matter for privacy: `candidates` applies every exclusion itself, and no
 * method returns an email or a reporter to the member they reported.
 */
export class InMemoryCompanionRepository implements CompanionRepository {
  private readonly optIns = new Map<string, Date>();
  private readonly blocks = new Set<string>();
  private readonly reports: StoredCompanionReport[] = [];

  constructor(
    private readonly members = new Map<string, KnownCompanionMember>(),
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Seeds a member. Test-only: production reads `User` and `MemberProfile`. */
  seedMember(userId: string, member: KnownCompanionMember): void {
    this.members.set(userId, member);
  }

  private pairKey(left: string, right: string): string {
    return `${left}\u0000${right}`;
  }

  async findOptIn(userId: string): Promise<Date | null> {
    return this.optIns.get(userId) ?? null;
  }

  async optIn(userId: string): Promise<Date> {
    const existing = this.optIns.get(userId);

    if (existing) {
      return existing;
    }

    const now = this.clock();
    this.optIns.set(userId, now);

    return now;
  }

  async optOut(userId: string): Promise<boolean> {
    return this.optIns.delete(userId);
  }

  async candidates(userId: string): Promise<CompanionMember[]> {
    const result: CompanionMember[] = [];

    for (const [id, optedInAt] of this.optIns) {
      if (id === userId) {
        continue;
      }

      if (
        this.blocks.has(this.pairKey(userId, id)) ||
        this.blocks.has(this.pairKey(id, userId))
      ) {
        continue;
      }

      const member = this.members.get(id);

      result.push({
        userId: id,
        displayName: member?.displayName ?? id,
        interests: [...(member?.interests ?? [])],
        optedInAt,
      });
    }

    return result.sort((left, right) =>
      left.userId.localeCompare(right.userId),
    );
  }

  async displayNames(userIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();

    for (const id of userIds) {
      const member = this.members.get(id);

      if (member) {
        names.set(id, member.displayName);
      }
    }

    return names;
  }

  async interestsOf(
    userIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const interests = new Map<string, string[]>();

    for (const id of userIds) {
      const member = this.members.get(id);

      if (member) {
        interests.set(id, [...member.interests]);
      }
    }

    return interests;
  }

  async block(blockerId: string, blockedId: string): Promise<boolean> {
    const key = this.pairKey(blockerId, blockedId);

    if (this.blocks.has(key)) {
      return false;
    }

    this.blocks.add(key);

    return true;
  }

  async unblock(blockerId: string, blockedId: string): Promise<boolean> {
    return this.blocks.delete(this.pairKey(blockerId, blockedId));
  }

  async isBlockedBetween(left: string, right: string): Promise<boolean> {
    return (
      this.blocks.has(this.pairKey(left, right)) ||
      this.blocks.has(this.pairKey(right, left))
    );
  }

  async listBlocks(userId: string): Promise<CompanionBlockView[]> {
    const rows: CompanionBlockView[] = [];

    for (const key of this.blocks) {
      const [blocker, blocked] = key.split('\u0000');

      if (blocker === userId) {
        rows.push({
          userId: blocked!,
          displayName: this.members.get(blocked!)?.displayName ?? blocked!,
          createdAt: this.clock().toISOString(),
        });
      }
    }

    return rows.sort((left, right) => left.userId.localeCompare(right.userId));
  }

  async report(input: {
    readonly reporterId: string;
    readonly reportedUserId: string;
    readonly category: CompanionReportCategory;
    readonly detail: string;
    readonly dedupeKey: string;
  }): Promise<{ report: CompanionReportView; created: boolean }> {
    const existing = this.reports.find(
      (row) =>
        `${row.reporterId}:${row.reportedUserId}:${row.category}` ===
        input.dedupeKey,
    );

    if (existing) {
      return { report: this.view(existing), created: false };
    }

    const row: StoredCompanionReport = {
      id: randomUUID(),
      reporterId: input.reporterId,
      reportedUserId: input.reportedUserId,
      category: input.category,
      detail: input.detail,
      createdAt: this.clock(),
    };
    this.reports.push(row);

    return { report: this.view(row), created: true };
  }

  private view(row: StoredCompanionReport): CompanionReportView {
    return {
      id: row.id,
      reportedUserId: row.reportedUserId,
      category: row.category,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listOwnReports(userId: string): Promise<CompanionReportView[]> {
    return this.reports
      .filter((row) => row.reporterId === userId)
      .sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
      )
      .map((row) => this.view(row));
  }

  async listForModeration(args: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<CompanionModerationView[]> {
    return [...this.reports]
      .sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
      )
      .slice(args.offset, args.offset + args.limit)
      .map((row) => ({
        ...this.view(row),
        reporterId: row.reporterId,
        reporterDisplayName:
          this.members.get(row.reporterId)?.displayName ?? row.reporterId,
        reportedDisplayName:
          this.members.get(row.reportedUserId)?.displayName ??
          row.reportedUserId,
      }));
  }

  async countForModeration(): Promise<number> {
    return this.reports.length;
  }

  async findReport(reportId: string): Promise<StoredCompanionReport | null> {
    return this.reports.find((row) => row.id === reportId) ?? null;
  }
}
