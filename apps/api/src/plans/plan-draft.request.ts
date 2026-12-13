import type { ProblemDetailsExceptionOptions } from '../common/http/problem-details.exception.js';
import { InvalidScheduleError, parseSchedule } from './domain/schedule.js';
import type { Schedule } from './domain/schedule.js';

/**
 * The bodies of the draft lifecycle.
 *
 * Identity is never in the body: the owner comes from the session and the group
 * is checked against the caller's membership. An unknown key is rejected, so a
 * client cannot send `ownerId`, a validator verdict or a cost total.
 */

export class PlanDraftRequestError extends Error {
  constructor(readonly problem: ProblemDetailsExceptionOptions) {
    super(problem.detail);
    this.name = 'PlanDraftRequestError';
  }
}

export interface CreatePlanInput {
  readonly schedule: Schedule;
  readonly groupId: string | null;
}

export interface UpdatePlanInput {
  readonly schedule: Schedule;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireObject(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
      title: 'Bad Request',
      detail: 'The request body must be a JSON object.',
    });
  }

  return body;
}

function rejectUnknownFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowedKeys = new Set(allowed);

  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new PlanDraftRequestError({
        status: 400,
        type: 'unknown-field',
        code: 'UNKNOWN_FIELD',
        title: 'Bad Request',
        detail: `Unknown field ${JSON.stringify(key)}. Allowed: ${allowed.join(', ')}.`,
        extensions: { field: key },
      });
    }
  }
}

function parseScheduleField(value: unknown): Schedule {
  if (value === undefined) {
    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-schedule',
      code: 'INVALID_SCHEDULE',
      title: 'Bad Request',
      detail: 'schedule is required.',
      extensions: { field: 'schedule' },
    });
  }

  try {
    return parseSchedule(value);
  } catch (error) {
    if (!(error instanceof InvalidScheduleError)) {
      throw error;
    }

    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-schedule',
      code: 'INVALID_SCHEDULE',
      title: 'Bad Request',
      detail: 'schedule does not match the required structure.',
      extensions: { field: 'schedule', issues: error.issues },
    });
  }
}

export function parseCreatePlanBody(body: unknown): CreatePlanInput {
  const record = requireObject(body);

  rejectUnknownFields(record, ['schedule', 'groupId']);

  const { groupId } = record;

  if (
    groupId !== undefined &&
    (typeof groupId !== 'string' || groupId.trim() === '')
  ) {
    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-group-id',
      code: 'INVALID_GROUP_ID',
      title: 'Bad Request',
      detail: 'groupId must be a non-empty string when provided.',
      extensions: { field: 'groupId' },
    });
  }

  return {
    schedule: parseScheduleField(record.schedule),
    groupId: (groupId as string | undefined) ?? null,
  };
}

export function parseUpdatePlanBody(body: unknown): UpdatePlanInput {
  const record = requireObject(body);

  rejectUnknownFields(record, ['schedule']);

  return { schedule: parseScheduleField(record.schedule) };
}
