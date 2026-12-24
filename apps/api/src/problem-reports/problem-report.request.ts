import type { ProblemDetailsExceptionOptions } from '../common/http/problem-details.exception.js';
import {
  MAX_DETAIL_LENGTH,
  isProblemCategory,
  type ProblemCategory,
} from './domain/problem-report.js';

/**
 * The request body of a problem report.
 *
 * Only what the member knows is accepted: the place, the category, their own
 * words, and optionally the run they saw it in. Identity is never in the body:
 * `reporterId` comes from the verified token, and an unknown key is rejected so
 * a client cannot smuggle one in.
 */

export class ProblemReportRequestError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'ProblemReportRequestError';
  }
}

export interface SubmitProblemReportInput {
  readonly placeId: string;
  readonly category: ProblemCategory;
  readonly detail: string;
  readonly runId: string | null;
}

const KEYS = new Set(['placeId', 'category', 'detail', 'runId']);

const ALLOWED = [...KEYS].join(', ');

/**
 * The longest place id the dataset can produce.
 *
 * The same bound the want-to-go list uses: an id of a megabyte is not a
 * plausible place, and refusing it early keeps "malformed" (400) distinct from
 * "well formed but unknown" (404).
 */
const MAX_PLACE_ID_LENGTH = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(
  type: string,
  code: string,
  detail: string,
  field: string,
): ProblemReportRequestError {
  return new ProblemReportRequestError({
    status: 400,
    type,
    code,
    title: 'Bad Request',
    detail,
    extensions: { field },
  });
}

export function parseProblemReportBody(
  body: unknown,
): SubmitProblemReportInput {
  if (!isRecord(body)) {
    throw new ProblemReportRequestError({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
      title: 'Bad Request',
      detail: 'The request body must be a JSON object.',
    });
  }

  for (const key of Object.keys(body)) {
    if (!KEYS.has(key)) {
      throw new ProblemReportRequestError({
        status: 400,
        type: 'unknown-field',
        code: 'UNKNOWN_FIELD',
        title: 'Bad Request',
        detail: `Unknown field ${JSON.stringify(key)}. Allowed: ${ALLOWED}.`,
        extensions: { field: key },
      });
    }
  }

  const { placeId, category, detail, runId } = body;

  if (
    typeof placeId !== 'string' ||
    placeId.trim() === '' ||
    placeId.length > MAX_PLACE_ID_LENGTH
  ) {
    throw invalid(
      'invalid-place-id',
      'INVALID_PLACE_ID',
      `placeId must be a place id of 1 to ${MAX_PLACE_ID_LENGTH} characters.`,
      'placeId',
    );
  }

  if (!isProblemCategory(category)) {
    throw invalid(
      'invalid-category',
      'INVALID_CATEGORY',
      'category must be one of: closed, wrong-price, too-far, not-a-good-fit.',
      'category',
    );
  }

  if (typeof detail !== 'string' || detail.trim() === '') {
    throw invalid(
      'invalid-detail',
      'INVALID_DETAIL',
      'detail must be a non-empty string.',
      'detail',
    );
  }

  if (detail.length > MAX_DETAIL_LENGTH) {
    throw invalid(
      'invalid-detail',
      'INVALID_DETAIL',
      `detail must be at most ${MAX_DETAIL_LENGTH} characters.`,
      'detail',
    );
  }

  if (runId !== undefined && runId !== null) {
    if (typeof runId !== 'string' || runId.trim() === '') {
      throw invalid(
        'invalid-run-id',
        'INVALID_RUN_ID',
        'runId must be a non-empty string when provided.',
        'runId',
      );
    }

    if (runId.length > MAX_PLACE_ID_LENGTH) {
      throw invalid(
        'invalid-run-id',
        'INVALID_RUN_ID',
        `runId must be at most ${MAX_PLACE_ID_LENGTH} characters.`,
        'runId',
      );
    }
  }

  return {
    placeId: placeId.trim(),
    category,
    detail: detail.trim(),
    runId: typeof runId === 'string' ? runId.trim() : null,
  };
}

/** The query of the report list: both filters are optional. */
export interface ProblemReportListQuery {
  readonly category?: ProblemCategory;
  readonly runId?: string;
}

export function parseProblemReportQuery(
  query: unknown,
): ProblemReportListQuery {
  if (!isRecord(query)) {
    return {};
  }

  const { category, runId } = query;

  if (category !== undefined) {
    if (!isProblemCategory(category)) {
      throw invalid(
        'invalid-category',
        'INVALID_CATEGORY',
        'category must be one of: closed, wrong-price, too-far, not-a-good-fit.',
        'category',
      );
    }
  }

  if (runId !== undefined) {
    if (
      typeof runId !== 'string' ||
      runId.trim() === '' ||
      runId.length > MAX_PLACE_ID_LENGTH
    ) {
      throw invalid(
        'invalid-run-id',
        'INVALID_RUN_ID',
        'runId must be a non-empty string when provided.',
        'runId',
      );
    }
  }

  return {
    ...(category === undefined ? {} : { category }),
    ...(runId === undefined ? {} : { runId: runId.trim() }),
  };
}
