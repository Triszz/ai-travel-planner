import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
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

/** Prisma's error code for a violated unique/primary-key constraint. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION
  );
}

/**
 * PostgreSQL implementation of Travel Companions.
 *
 * The exclusions of matching live in the `where` of one query, so a read path
 * cannot return someone who is opted out, is the caller, or is blocked in
 * either direction. Only interests and display names are selected: an email is
 * never read here, so it cannot be returned or logged by accident.
 */
export class PrismaCompanionRepository implements CompanionRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async findOptIn(userId: string): Promise<Date | null> {
    const row = await this.clientSource().companionProfile.findUnique({
      where: { userId },
      select: { optedInAt: true },
    });

    return row?.optedInAt ?? null;
  }

  async optIn(userId: string): Promise<Date> {
    const row = await this.clientSource().companionProfile.upsert({
      where: { userId },
      create: { userId },
      // A second opt-in keeps the first time: the decision did not change.
      update: {},
      select: { optedInAt: true },
    });

    return row.optedInAt;
  }

  async optOut(userId: string): Promise<boolean> {
    const result = await this.clientSource().companionProfile.deleteMany({
      where: { userId },
    });

    return result.count > 0;
  }

  async candidates(userId: string): Promise<CompanionMember[]> {
    const client = this.clientSource();
    const rows = await client.companionProfile.findMany({
      where: {
        userId: { not: userId },
        user: {
          companionBlocksMade: { none: { blockedId: userId } },
          companionBlocksReceived: { none: { blockerId: userId } },
        },
      },
      select: {
        userId: true,
        optedInAt: true,
        user: {
          select: {
            displayName: true,
            profile: { select: { interests: true } },
          },
        },
      },
    });

    return rows.map((row) => ({
      userId: row.userId,
      displayName: row.user.displayName,
      interests: [...(row.user.profile?.interests ?? [])],
      optedInAt: row.optedInAt,
    }));
  }

  async displayNames(userIds: readonly string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) {
      return new Map();
    }

    const rows = await this.clientSource().user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, displayName: true },
    });

    return new Map(rows.map((row) => [row.id, row.displayName]));
  }

  async interestsOf(
    userIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    if (userIds.length === 0) {
      return new Map();
    }

    const rows = await this.clientSource().memberProfile.findMany({
      where: { userId: { in: [...userIds] } },
      select: { userId: true, interests: true },
    });

    return new Map(rows.map((row) => [row.userId, [...row.interests]]));
  }

  async block(blockerId: string, blockedId: string): Promise<boolean> {
    try {
      await this.clientSource().companionBlock.create({
        data: { blockerId, blockedId },
      });

      return true;
    } catch (error) {
      // The pair is the primary key: a duplicate is the caller repeating an
      // intent that already holds, so it is reported as "already there".
      if (isUniqueViolation(error)) {
        return false;
      }

      throw error;
    }
  }

  async unblock(blockerId: string, blockedId: string): Promise<boolean> {
    const result = await this.clientSource().companionBlock.deleteMany({
      where: { blockerId, blockedId },
    });

    return result.count > 0;
  }

  async isBlockedBetween(left: string, right: string): Promise<boolean> {
    const count = await this.clientSource().companionBlock.count({
      where: {
        OR: [
          { blockerId: left, blockedId: right },
          { blockerId: right, blockedId: left },
        ],
      },
    });

    return count > 0;
  }

  async listBlocks(userId: string): Promise<CompanionBlockView[]> {
    const rows = await this.clientSource().companionBlock.findMany({
      where: { blockerId: userId },
      select: {
        blockedId: true,
        createdAt: true,
        blocked: { select: { displayName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((row) => ({
      userId: row.blockedId,
      displayName: row.blocked.displayName,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async report(input: {
    readonly reporterId: string;
    readonly reportedUserId: string;
    readonly category: CompanionReportCategory;
    readonly detail: string;
    readonly dedupeKey: string;
  }): Promise<{ report: CompanionReportView; created: boolean }> {
    const client = this.clientSource();
    const existing = await client.companionReport.findUnique({
      where: { dedupeKey: input.dedupeKey },
    });

    if (existing) {
      return { report: toView(existing), created: false };
    }

    try {
      const row = await client.companionReport.create({ data: { ...input } });

      return { report: toView(row), created: true };
    } catch (error) {
      // Two concurrent identical reports: one wins, the other reads the row.
      if (isUniqueViolation(error)) {
        const row = await client.companionReport.findUniqueOrThrow({
          where: { dedupeKey: input.dedupeKey },
        });

        return { report: toView(row), created: false };
      }

      throw error;
    }
  }

  async listOwnReports(userId: string): Promise<CompanionReportView[]> {
    const rows = await this.clientSource().companionReport.findMany({
      where: { reporterId: userId },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map(toView);
  }

  async listForModeration(args: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<CompanionModerationView[]> {
    const rows = await this.clientSource().companionReport.findMany({
      orderBy: { createdAt: 'desc' },
      take: args.limit,
      skip: args.offset,
      include: {
        reporter: { select: { displayName: true } },
        reported: { select: { displayName: true } },
      },
    });

    return rows.map((row) => ({
      ...toView(row),
      reporterId: row.reporterId,
      reporterDisplayName: row.reporter.displayName,
      reportedDisplayName: row.reported.displayName,
    }));
  }

  async countForModeration(): Promise<number> {
    return this.clientSource().companionReport.count();
  }

  async findReport(reportId: string): Promise<StoredCompanionReport | null> {
    const row = await this.clientSource().companionReport.findUnique({
      where: { id: reportId },
    });

    return row === null
      ? null
      : {
          id: row.id,
          reporterId: row.reporterId,
          reportedUserId: row.reportedUserId,
          category: row.category as CompanionReportCategory,
          detail: row.detail,
          createdAt: row.createdAt,
        };
  }
}

/** Only the columns a member may see about their own report. */
function toView(row: {
  id: string;
  reportedUserId: string;
  category: string;
  detail: string;
  createdAt: Date;
}): CompanionReportView {
  return {
    id: row.id,
    reportedUserId: row.reportedUserId,
    category: row.category as CompanionReportCategory,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}
