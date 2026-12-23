import type { ProblemDetailsExceptionOptions } from '../common/http/problem-details.exception.js';
import type { PlanEditor } from './domain/plan-editor.js';

/** The only body accepted when granting or revoking a draft editor. */
export interface PlanEditorBody {
  readonly userId: string;
}

export class PlanEditorRequestError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'PlanEditorRequestError';
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses the grant body; identity fields other than the target are rejected. */
export function parsePlanEditorBody(body: unknown): PlanEditorBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new PlanEditorRequestError({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
      title: 'Bad Request',
      detail: 'The request body must be a JSON object.',
    });
  }

  const record = body as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (key !== 'userId') {
      throw new PlanEditorRequestError({
        status: 400,
        type: 'unknown-field',
        code: 'UNKNOWN_FIELD',
        title: 'Bad Request',
        detail: `Unknown field ${JSON.stringify(key)}. Allowed: userId.`,
        extensions: { field: key },
      });
    }
  }

  const { userId } = record;

  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
    throw new PlanEditorRequestError({
      status: 400,
      type: 'invalid-editor-id',
      code: 'INVALID_EDITOR_ID',
      title: 'Bad Request',
      detail: 'userId must be a valid UUID.',
      extensions: { field: 'userId' },
    });
  }

  return { userId };
}

export function isPlanEditorId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function grantCreated(granted: PlanEditor): {
  planId: string;
  userId: string;
  createdAt: string;
} {
  return {
    planId: granted.planId,
    userId: granted.userId,
    createdAt: granted.createdAt.toISOString(),
  };
}
