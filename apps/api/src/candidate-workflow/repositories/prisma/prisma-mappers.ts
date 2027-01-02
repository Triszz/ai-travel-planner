import type { Prisma } from '../../../generated/prisma/client.js';
import {
  IdempotencyFingerprintConflictError,
  ShortlistVersionConflictError,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type CandidateItemRecord,
  type CandidateShortlistRecord,
  type CandidateShortlistWithItems,
  type ExpiredLeaseRecovery,
  type ExecutionAttemptRecord,
  type ExecutionWindowRecord,
  type IdempotencyCompletion,
  type IdempotencyOperationRecord,
  type IdempotencyRecord,
  type NewCandidateItem,
  type NewCandidateShortlist,
  type NewIdempotencyRecord,
  type RepairRoundRequest,
  type ReservationFinalization,
  type ReservationRequest,
  type ReservationResult,
  type ShortlistConfirmation,
  type ShortlistStateUpdate,
  type CandidateItemUpdate,
} from '../../persistence.types.js';

/// Prisma 7 transaction client. A PrismaClient also satisfies this shape for
/// callers that already hold a transaction or want a single-statement call.
export type DbClient = Prisma.TransactionClient;

const UNIQUE_VIOLATION = 'P2002';

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

/**
 * Canonical JSON representation for semantic fingerprint equality.
 *
 * PostgreSQL `jsonb` normalizes object key order on write, while JavaScript
 * request objects preserve insertion order. Canonicalizing object keys makes
 * `sameJson` independent of insertion order (DQ-06) without normalizing,
 * defaulting or coercing any values: `null`, missing keys, `""`, `0`, `false`,
 * numbers and numeric strings all remain distinct. Arrays keep their order.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function idempotencyScope(
  ownerId: string,
  endpoint: string,
  idempotencyKey: string,
): string {
  return JSON.stringify([ownerId, endpoint, idempotencyKey]);
}

export function toShortlist(row: {
  id: string;
  runId: string;
  ownerId: string;
  groupId: string | null;
  status: string;
  stage: string | null;
  attempt: number;
  version: number;
  confirmedAt: Date | null;
  confirmedBy: string | null;
  expiresAt: Date | null;
  planningInput: Prisma.JsonValue | null;
  schedulePlanId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): CandidateShortlistRecord {
  return {
    id: row.id,
    runId: row.runId,
    ownerId: row.ownerId,
    groupId: row.groupId,
    status: row.status,
    stage: row.stage,
    attempt: row.attempt,
    version: row.version,
    confirmedAt: row.confirmedAt,
    confirmedBy: row.confirmedBy,
    expiresAt: row.expiresAt,
    // Written only by the collection service, from an already validated body.
    planningInput:
      row.planningInput as unknown as CandidateShortlistRecord['planningInput'],
    schedulePlanId: row.schedulePlanId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toItem(row: {
  candidateId: string;
  shortlistId: string;
  placeId: string;
  ordinal: number;
  scores: Prisma.JsonValue;
  reasoning: Prisma.JsonValue;
  selection: boolean;
  pinned: boolean;
  provenance: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}): CandidateItemRecord {
  return {
    candidateId: row.candidateId,
    shortlistId: row.shortlistId,
    placeId: row.placeId,
    ordinal: row.ordinal,
    scores: row.scores,
    reasoning: row.reasoning,
    selection: row.selection,
    pinned: row.pinned,
    provenance: row.provenance,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toAccount(row: {
  logicalRunId: string;
  toolCallsUsed: number;
  repairRoundsUsed: number;
  activeMsUsed: number;
  nextToolSeq: number;
  nextWindowSeq: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): BudgetAccountRecord {
  return {
    logicalRunId: row.logicalRunId,
    toolCallsUsed: row.toolCallsUsed,
    repairRoundsUsed: row.repairRoundsUsed,
    activeMsUsed: row.activeMsUsed,
    nextToolSeq: row.nextToolSeq,
    nextWindowSeq: row.nextWindowSeq,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toOperation(row: {
  logicalRunId: string;
  operationId: string;
  operationType: string;
  resourceKind: string;
  payloadFingerprint: string | null;
  status: string;
  leaseExpiresAt: Date | null;
  settlementOutcome: string | null;
  actualMs: number | null;
  settledAt: Date | null;
  recoveredAt: Date | null;
  legacyRow: boolean;
  createdAt: Date;
  updatedAt: Date;
}): IdempotencyOperationRecord {
  return {
    logicalRunId: row.logicalRunId,
    operationId: row.operationId,
    operationType: row.operationType,
    resourceKind: row.resourceKind,
    payloadFingerprint: row.payloadFingerprint,
    status: row.status,
    leaseExpiresAt: row.leaseExpiresAt,
    settlementOutcome: row.settlementOutcome,
    actualMs: row.actualMs,
    settledAt: row.settledAt,
    recoveredAt: row.recoveredAt,
    legacyRow: row.legacyRow,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toReservation(row: {
  reservationId: string;
  logicalRunId: string;
  stage: string;
  attempt: number;
  seq: number;
  workerId: string;
  status: string;
  outcome: string | null;
  leaseExpiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  operationId?: string | null;
  legacyRow?: boolean;
  resourceKind?: string;
}): BudgetReservationRecord {
  return {
    reservationId: row.reservationId,
    logicalRunId: row.logicalRunId,
    stage: row.stage,
    attempt: row.attempt,
    seq: row.seq,
    workerId: row.workerId,
    status: row.status,
    outcome: row.outcome,
    leaseExpiresAt: row.leaseExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.operationId !== undefined ? { operationId: row.operationId } : {}),
    ...(row.legacyRow !== undefined ? { legacyRow: row.legacyRow } : {}),
    ...(row.resourceKind !== undefined
      ? { resourceKind: row.resourceKind }
      : {}),
  };
}

export function toWindow(row: {
  id: string;
  logicalRunId: string;
  stage: string;
  attempt: number;
  seq: number;
  workerId: string;
  reservedMs: number;
  actualMs: number | null;
  status: string;
  leaseExpiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  operationId?: string | null;
  reservationId?: string | null;
  legacyRow?: boolean;
  resourceKind?: string;
}): ExecutionWindowRecord {
  return {
    id: row.id,
    logicalRunId: row.logicalRunId,
    stage: row.stage,
    attempt: row.attempt,
    seq: row.seq,
    workerId: row.workerId,
    reservedMs: row.reservedMs,
    actualMs: row.actualMs,
    status: row.status,
    leaseExpiresAt: row.leaseExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.operationId !== undefined ? { operationId: row.operationId } : {}),
    ...(row.reservationId !== undefined
      ? { reservationId: row.reservationId }
      : {}),
    ...(row.legacyRow !== undefined ? { legacyRow: row.legacyRow } : {}),
    ...(row.resourceKind !== undefined
      ? { resourceKind: row.resourceKind }
      : {}),
  };
}

export function toAttempt(row: {
  id: string;
  logicalRunId: string;
  stage: string;
  attempt: number;
  workerId: string;
  status: string;
  idempotencyScope: string | null;
  leaseExpiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}): ExecutionAttemptRecord {
  return {
    id: row.id,
    logicalRunId: row.logicalRunId,
    stage: row.stage,
    attempt: row.attempt,
    workerId: row.workerId,
    status: row.status,
    idempotencyScope: row.idempotencyScope,
    leaseExpiresAt: row.leaseExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toIdempotency(row: {
  scope: string;
  ownerId: string;
  endpoint: string;
  idempotencyKey: string;
  runId: string | null;
  fingerprint: Prisma.JsonValue;
  status: string;
  responseStatus: number | null;
  responseBody: Prisma.JsonValue | null;
  resultRef: string | null;
  leaseExpiresAt: Date;
  workerId: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}): IdempotencyRecord {
  return {
    scope: row.scope,
    ownerId: row.ownerId,
    endpoint: row.endpoint,
    idempotencyKey: row.idempotencyKey,
    runId: row.runId,
    fingerprint: row.fingerprint,
    status: row.status,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    resultRef: row.resultRef,
    leaseExpiresAt: row.leaseExpiresAt,
    workerId: row.workerId,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/**
 * Encodes any JSON value for a `::jsonb` raw-parameter placeholder.
 *
 * Prisma 7.10.1's tagged `$queryRaw` pipeline serializes plain objects to a
 * JSON string but passes arrays as `arity: "list"` (which `pg` expands into a
 * PostgreSQL array literal) and leaves primitive strings unchanged. Binding
 * those raw values directly into a `JSONB` column therefore fails with
 * `22P02 invalid input syntax for type json` for arrays and unquoted strings.
 *
 * `JSON.stringify` here produces the exact PostgreSQL JSONB text
 * representation for every JSON type — object, array, string (quoted),
 * number, boolean and JSON `null` (`"null"` text, distinct from SQL NULL) —
 * and the caller appends `::jsonb` so PostgreSQL parses the bound text as
 * JSONB. The value remains a bound parameter, never interpolated SQL.
 */
export function asJsonbParameter(value: unknown): string {
  return JSON.stringify(value);
}

export function asDbClient(client?: unknown): DbClient {
  if (client === undefined) {
    throw new Error('A Prisma transaction client is required');
  }
  return client as DbClient;
}

export type {
  CandidateItemUpdate,
  CandidateShortlistWithItems,
  ExpiredLeaseRecovery,
  IdempotencyCompletion,
  NewCandidateItem,
  NewCandidateShortlist,
  NewIdempotencyRecord,
  RepairRoundRequest,
  ReservationFinalization,
  ReservationRequest,
  ReservationResult,
  ShortlistConfirmation,
  ShortlistStateUpdate,
};
export {
  IdempotencyFingerprintConflictError,
  ShortlistVersionConflictError,
  WorkerFenceError,
};
