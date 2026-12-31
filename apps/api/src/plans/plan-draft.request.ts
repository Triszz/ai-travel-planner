import type { ProblemDetailsExceptionOptions } from '../common/http/problem-details.exception.js';
import {
  MAX_STARTING_POINT_LENGTH,
  isClockTime,
  requestWindowProblem,
} from '../agent/domain/request-window.js';
import { InvalidScheduleError, parseSchedule } from './domain/schedule.js';
import type { Schedule } from './domain/schedule.js';
import type { PlanMode, PlanTripContext } from './domain/plan.js';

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
  /**
   * The request this draft belongs to, if it was opened through the lifecycle
   * endpoint. Both values travel together: an id without a mode could not be
   * attributed, and a mode without an id could not be correlated.
   */
  readonly requestId: string | null;
  readonly mode: PlanMode | null;
  /**
   * The confirmed candidate shortlist this agent draft is bound to.
   * Manual and legacy plans leave this unset.
   */
  readonly shortlistRunId?: string | null;
  /**
   * The trip context the plan was made for, if the caller has one.
   *
   * It is optional so an existing client keeps working, but a plan without it
   * cannot have its first travel leg or requested window checked at Save: Save
   * then validates stops only, exactly as before.
   */
  readonly trip: PlanTripContext | null;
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

/**
 * The request id and mode of a draft, if the body carries them.
 *
 * They are optional so an unmeasured caller (a test, a script, the CLI) keeps
 * working, but they are never half-accepted: a request id without a mode, or a
 * mode without an id, is a 400 rather than a draft that cannot be attributed.
 * The id is the API's own UUID minted at request open, and the mode is one of
 * two known values, so a client can only echo what it was given.
 */
function parseRequestLifecycle(record: Record<string, unknown>): {
  requestId: string | null;
  mode: PlanMode | null;
} {
  const { requestId, mode } = record;

  if (requestId === undefined && mode === undefined) {
    return { requestId: null, mode: null };
  }

  const problem = (field: string, detail: string) =>
    new PlanDraftRequestError({
      status: 400,
      type: 'invalid-request-lifecycle',
      code: 'INVALID_REQUEST_LIFECYCLE',
      title: 'Bad Request',
      detail,
      extensions: { field },
    });

  if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) {
    throw problem(
      'requestId',
      'requestId must be the request id returned when the request was opened.',
    );
  }

  if (mode !== 'agent' && mode !== 'manual') {
    throw problem('mode', 'mode must be "agent" or "manual".');
  }

  return { requestId, mode };
}

export function parseCreatePlanBody(body: unknown): CreatePlanInput {
  const record = requireObject(body);

  rejectUnknownFields(record, [
    'schedule',
    'groupId',
    'tripDate',
    'hoursFrom',
    'hoursTo',
    'startingPoint',
    'requestId',
    'mode',
    'shortlistRunId',
  ]);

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

  const lifecycle = parseRequestLifecycle(record);
  const shortlistRunId = parseShortlistRunId(record);

  if (shortlistRunId !== null && lifecycle.mode !== 'agent') {
    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-shortlist-run-id',
      code: 'INVALID_SHORTLIST_RUN_ID',
      title: 'Bad Request',
      detail: 'shortlistRunId is only valid for agent plans.',
      extensions: { field: 'shortlistRunId' },
    });
  }

  return {
    schedule: parseScheduleField(record.schedule),
    groupId: (groupId as string | undefined) ?? null,
    trip: parseTripContext(record),
    ...lifecycle,
    shortlistRunId,
  };
}

function parseShortlistRunId(record: Record<string, unknown>): string | null {
  const value = record.shortlistRunId;

  if (value === undefined) {
    return null;
  }

  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new PlanDraftRequestError({
      status: 400,
      type: 'invalid-shortlist-run-id',
      code: 'INVALID_SHORTLIST_RUN_ID',
      title: 'Bad Request',
      detail: 'shortlistRunId must be the run id returned by the server.',
      extensions: { field: 'shortlistRunId' },
    });
  }

  return value;
}

/**
 * The optional trip context of a draft.
 *
 * Either all four values are present or none is: a starting point without its
 * hours would drop the first travel leg silently, and hours without the date
 * would leave the weather anchor guessed.
 */
function parseTripContext(
  record: Record<string, unknown>,
): PlanTripContext | null {
  const fields = ['tripDate', 'hoursFrom', 'hoursTo', 'startingPoint'] as const;
  const present = fields.filter((field) => record[field] !== undefined);

  if (present.length === 0) {
    return null;
  }

  const problem = (field: string, detail: string) =>
    new PlanDraftRequestError({
      status: 400,
      type: 'invalid-trip-context',
      code: 'INVALID_TRIP_CONTEXT',
      title: 'Bad Request',
      detail,
      extensions: { field },
    });

  if (present.length !== fields.length) {
    throw problem(
      present[0]!,
      `tripDate, hoursFrom, hoursTo and startingPoint must be given together (missing: ${fields
        .filter((field) => record[field] === undefined)
        .join(', ')}).`,
    );
  }

  const { tripDate, hoursFrom, hoursTo } = record;
  const startingPoint = record.startingPoint;

  if (
    typeof tripDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(tripDate) ||
    new Date(`${tripDate}T00:00:00Z`).toISOString().slice(0, 10) !== tripDate
  ) {
    throw problem('tripDate', 'tripDate must be a real calendar date.');
  }

  if (!isClockTime(hoursFrom) || !isClockTime(hoursTo)) {
    throw problem('hoursFrom', 'hoursFrom and hoursTo must be HH:MM.');
  }

  if (
    typeof startingPoint !== 'string' ||
    startingPoint.trim() === '' ||
    startingPoint.length > MAX_STARTING_POINT_LENGTH
  ) {
    throw problem(
      'startingPoint',
      `startingPoint must be a place id of 1 to ${MAX_STARTING_POINT_LENGTH} characters.`,
    );
  }

  const trip: PlanTripContext = {
    date: tripDate,
    hoursFrom,
    hoursTo,
    startingPoint: startingPoint.trim(),
  };

  const window = requestWindowProblem({
    hoursFrom: trip.hoursFrom,
    hoursTo: trip.hoursTo,
    startingPoint: trip.startingPoint,
  });

  if (window !== null) {
    throw problem('hoursFrom', window);
  }

  return trip;
}

export function parseUpdatePlanBody(body: unknown): UpdatePlanInput {
  const record = requireObject(body);

  rejectUnknownFields(record, ['schedule']);

  return { schedule: parseScheduleField(record.schedule) };
}
