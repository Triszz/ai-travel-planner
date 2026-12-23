import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  COMPANION_PAGE_LIMIT,
  MAX_COMPANION_PAGE_LIMIT,
  MAX_COMPANION_REPORT_DETAIL,
  isCompanionReportCategory,
  matchExplanation,
  matchScore,
  type CompanionBlockView,
  type CompanionCandidateList,
  type CompanionModerationView,
  type CompanionReportView,
  type CompanionStateView,
} from './domain/companion.js';
import type { CompanionRepository } from './companion.repository.js';

function problem(
  status: number,
  type: string,
  code: string,
  title: string,
  detail: string,
): ProblemDetailsException {
  return new ProblemDetailsException({ status, type, code, title, detail });
}

/** The same 404 for "no such member" and "not visible to you". */
function companionNotFound(): ProblemDetailsException {
  return problem(
    404,
    'companion-not-found',
    'COMPANION_NOT_FOUND',
    'Not Found',
    'The requested member was not found.',
  );
}

function invalid(detail: string, field: string): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
    extensions: { field },
  });
}

function forbidden(detail: string): ProblemDetailsException {
  return problem(403, 'forbidden', 'FORBIDDEN', 'Forbidden', detail);
}

export interface CompanionsDependencies {
  readonly companions: CompanionRepository;
  readonly accounts: {
    findAccount(
      userId: string,
    ): Promise<{ readonly id: string; readonly adminRole: string } | null>;
  };
}

/** The longest user id a request may name. */
const MAX_USER_ID_LENGTH = 64;

/**
 * Travel Companions: opt-in, matching, blocking, reporting.
 *
 * Every method takes the caller's id first and never trusts a body for it. The
 * rules that matter are here, not in a controller and not in the UI:
 *
 * - a member is matched only if they opted in (the repository's query),
 * - a member is never matched with themselves,
 * - a block excludes both directions,
 * - a report is private to its reporter and to a moderator.
 */
export class CompanionsService {
  constructor(private readonly dependencies: CompanionsDependencies) {}

  private async requireAccount(userId: string) {
    const account = await this.dependencies.accounts.findAccount(userId);

    if (!account) {
      throw problem(
        401,
        'invalid-token',
        'INVALID_TOKEN',
        'Unauthorized',
        'The signed-in account could not be found.',
      );
    }

    return account;
  }

  private userId(value: unknown, field: string): string {
    if (
      typeof value !== 'string' ||
      value.trim() === '' ||
      value.length > MAX_USER_ID_LENGTH
    ) {
      throw invalid(`${field} must be a non-empty user id.`, field);
    }

    return value.trim();
  }

  private page(query: unknown): { limit: number; offset: number } {
    const record =
      typeof query === 'object' && query !== null && !Array.isArray(query)
        ? (query as Record<string, unknown>)
        : {};

    const limit =
      record.limit === undefined ? COMPANION_PAGE_LIMIT : Number(record.limit);
    const offset = record.offset === undefined ? 0 : Number(record.offset);

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_COMPANION_PAGE_LIMIT
    ) {
      throw invalid(
        `limit must be an integer from 1 to ${MAX_COMPANION_PAGE_LIMIT}.`,
        'limit',
      );
    }

    if (!Number.isInteger(offset) || offset < 0) {
      throw invalid('offset must be a non-negative integer.', 'offset');
    }

    return { limit, offset };
  }

  /** The caller's own opt-in state. Never another member's. */
  async state(userId: string): Promise<CompanionStateView> {
    await this.requireAccount(userId);

    const optedInAt = await this.dependencies.companions.findOptIn(userId);

    return {
      optedIn: optedInAt !== null,
      optedInAt: optedInAt === null ? null : optedInAt.toISOString(),
    };
  }

  /**
   * Opts in. Idempotent: a second call keeps the first time, so the timestamp
   * never looks like a new decision when it was the same one.
   */
  async optIn(userId: string): Promise<CompanionStateView> {
    await this.requireAccount(userId);

    const optedInAt = await this.dependencies.companions.optIn(userId);

    return { optedIn: true, optedInAt: optedInAt.toISOString() };
  }

  /**
   * Opts out. It removes the row, so the next candidate query cannot see the
   * member: exclusion is immediate, not eventually consistent.
   */
  async optOut(userId: string): Promise<CompanionStateView> {
    await this.requireAccount(userId);
    await this.dependencies.companions.optOut(userId);

    return { optedIn: false, optedInAt: null };
  }

  /**
   * The members this caller could travel with, best score first.
   *
   * The repository already applied every exclusion; this adds the score, the
   * explanation and the paging. A member who has not opted in is refused: the
   * feature is reciprocal, so someone who is not discoverable does not browse
   * others either.
   */
  async candidates(
    userId: string,
    query: unknown,
  ): Promise<CompanionCandidateList> {
    await this.requireAccount(userId);

    if ((await this.dependencies.companions.findOptIn(userId)) === null) {
      throw forbidden(
        'Opt in to Travel Companions before browsing other members.',
      );
    }

    const { limit, offset } = this.page(query);
    const [eligible, mine] = await Promise.all([
      this.dependencies.companions.candidates(userId),
      this.dependencies.companions.interestsOf([userId]),
    ]);
    const myInterests = mine.get(userId) ?? [];

    const scored = eligible
      .map((member) => {
        const { score, shared } = matchScore(myInterests, member.interests);

        return {
          userId: member.userId,
          displayName: member.displayName,
          score,
          sharedInterests: shared,
          explanation: matchExplanation(shared),
        };
      })
      // A stable order: score first, then the id, so paging cannot show the
      // same member twice or skip one when scores tie.
      .sort((left, right) =>
        left.score === right.score
          ? left.userId.localeCompare(right.userId)
          : right.score - left.score,
      );

    return {
      items: scored.slice(offset, offset + limit),
      total: scored.length,
      limit,
      offset,
    };
  }

  async block(userId: string, targetId: string): Promise<void> {
    await this.requireAccount(userId);
    const target = this.userId(targetId, 'userId');

    if (target === userId) {
      throw invalid('A member cannot block themselves.', 'userId');
    }

    const names = await this.dependencies.companions.displayNames([target]);

    if (!names.has(target)) {
      throw companionNotFound();
    }

    // A duplicate is a success, not a conflict: the caller's intent ("this
    // member is blocked") already holds, and an error would invite a retry.
    await this.dependencies.companions.block(userId, target);
  }

  async unblock(userId: string, targetId: string): Promise<void> {
    await this.requireAccount(userId);
    const target = this.userId(targetId, 'userId');

    if (target === userId) {
      throw invalid('A member cannot unblock themselves.', 'userId');
    }

    await this.dependencies.companions.unblock(userId, target);
  }

  async blocks(userId: string): Promise<readonly CompanionBlockView[]> {
    await this.requireAccount(userId);

    return this.dependencies.companions.listBlocks(userId);
  }

  /**
   * Reports another member.
   *
   * The report is stored against the caller, never against a body id, and a
   * repeated identical report returns the first one instead of piling up rows.
   * The reported member is only checked to exist: they are not told, and the
   * response never echoes anything about them beyond their id.
   */
  async report(userId: string, body: unknown): Promise<CompanionReportView> {
    await this.requireAccount(userId);

    const fields =
      typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;

    if (fields === null) {
      throw invalid('The request body must be a JSON object.', 'body');
    }

    for (const key of Object.keys(fields)) {
      if (key !== 'userId' && key !== 'category' && key !== 'detail') {
        throw invalid(
          `Unknown field ${JSON.stringify(key)}. Allowed: userId, category, detail.`,
          key,
        );
      }
    }

    const target = this.userId(fields.userId, 'userId');

    if (target === userId) {
      throw invalid('A member cannot report themselves.', 'userId');
    }

    if (!isCompanionReportCategory(fields.category)) {
      throw invalid(
        'category must be one of: harassment, spam, impersonation, inappropriate, other.',
        'category',
      );
    }

    if (typeof fields.detail !== 'string' || fields.detail.trim() === '') {
      throw invalid('detail must be a non-empty string.', 'detail');
    }

    if (fields.detail.length > MAX_COMPANION_REPORT_DETAIL) {
      throw invalid(
        `detail must be at most ${MAX_COMPANION_REPORT_DETAIL} characters.`,
        'detail',
      );
    }

    const names = await this.dependencies.companions.displayNames([target]);

    if (!names.has(target)) {
      throw companionNotFound();
    }

    const result = await this.dependencies.companions.report({
      reporterId: userId,
      reportedUserId: target,
      category: fields.category,
      detail: fields.detail.trim(),
      dedupeKey: `${userId}:${target}:${fields.category}`,
    });

    return result.report;
  }

  async ownReports(userId: string): Promise<readonly CompanionReportView[]> {
    await this.requireAccount(userId);

    return this.dependencies.companions.listOwnReports(userId);
  }

  /**
   * The moderation queue.
   *
   * It reuses the admin role the posts feature already reads from the database:
   * there is no second moderation model. A non-admin is refused here, so
   * calling the route directly cannot bypass the UI.
   */
  async moderationQueue(
    userId: string,
    query: unknown,
  ): Promise<{
    items: readonly CompanionModerationView[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const account = await this.requireAccount(userId);

    if (account.adminRole !== 'ADMIN') {
      throw forbidden('Only an admin may read companion reports.');
    }

    const { limit, offset } = this.page(query);

    return {
      items: await this.dependencies.companions.listForModeration({
        limit,
        offset,
      }),
      total: await this.dependencies.companions.countForModeration(),
      limit,
      offset,
    };
  }
}
