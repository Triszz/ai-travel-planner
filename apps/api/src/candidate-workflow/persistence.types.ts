/// Gate A (T-A19) approved policy constants and durable ledger state-machine types.
/// D1-D8a are Product Owner decisions; lease margins in D2/D3 remain unmeasured
/// engineering assumptions until empirically validated.

export const BUDGET_LIMITS = {
  MAX_TOOL_CALLS: 12,
  MAX_REPAIR_ROUNDS: 2,
  MAX_ACTIVE_MS: 90_000,
  /// D1: one cumulative active-time budget across COLLECTION and SCHEDULE.
  OPERATION_WINDOW_MS: 30_000,
} as const;

export const LEDGER_LEASE = {
  /// D2: lease/fencing interval, NOT an operation timeout.
  LEASE_MS: 75_000,
  /// D3: heartbeat interval; PostgreSQL NOW() is the persisted time authority.
  HEARTBEAT_INTERVAL_MS: 10_000,
} as const;

export const BUDGET_RESERVATION_OUTCOMES = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  TIMEOUT: 'timeout',
  INVALID_ARGUMENTS: 'invalid-arguments',
  INTERRUPTED: 'interrupted',
  CANCELLED: 'cancelled',
} as const;

export type BudgetReservationOutcome =
  (typeof BUDGET_RESERVATION_OUTCOMES)[keyof typeof BUDGET_RESERVATION_OUTCOMES];

export const OPERATION_TYPES = {
  REPAIR_ROUND: 'repair-round',
  TOOL_DISPATCH: 'tool-dispatch',
  MODEL_OPERATION: 'model-operation',
} as const;

export const RESOURCE_KINDS = {
  REPAIR: 'REPAIR',
  TOOL: 'TOOL',
  MODEL: 'MODEL',
} as const;

export const OPERATION_STATUSES = {
  /// Transient only inside one atomic transaction; never committed.
  CLAIMED: 'CLAIMED',
  DISPATCH_AUTHORIZED: 'DISPATCH_AUTHORIZED',
  DISPATCH_STARTED: 'DISPATCH_STARTED',
  SETTLED: 'SETTLED',
  UNCERTAIN: 'UNCERTAIN',
  RECOVERED: 'RECOVERED',
} as const;

export const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

/// The validated request a shortlist was collected for. The group is not part
/// of it: the shortlist row already owns that association.
export interface ShortlistPlanningInput {
  readonly prompt: string;
  readonly date: string;
  readonly hoursFrom: string;
  readonly hoursTo: string;
  readonly startingPoint: string;
  readonly amountVnd: number | null;
}

export interface CandidateShortlistRecord {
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
  /// Null or absent for shortlists created before the column existed.
  planningInput?: ShortlistPlanningInput | null;
  schedulePlanId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CandidateItemRecord {
  candidateId: string;
  shortlistId: string;
  placeId: string;
  ordinal: number;
  scores: unknown;
  reasoning: unknown;
  selection: boolean;
  pinned: boolean;
  provenance: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface CandidateShortlistWithItems {
  shortlist: CandidateShortlistRecord;
  items: CandidateItemRecord[];
}

export interface NewCandidateShortlist {
  runId: string;
  ownerId: string;
  groupId: string | null;
  status: string;
  stage?: string | null;
  expiresAt?: Date | null;
  planningInput?: ShortlistPlanningInput;
}

export interface NewCandidateItem {
  candidateId?: string;
  shortlistId: string;
  placeId: string;
  ordinal: number;
  scores: unknown;
  reasoning: unknown;
  selection?: boolean;
  pinned?: boolean;
  provenance: unknown;
}

export interface ShortlistStateUpdate {
  expectedVersion: number;
  status?: string;
  stage?: string | null;
  attempt?: number;
  expiresAt?: Date | null;
  schedulePlanId?: string;
}

export interface ShortlistConfirmation {
  expectedVersion: number;
  status: string;
  confirmedAt: Date;
  confirmedBy: string;
}

export interface CandidateItemUpdate {
  expectedVersion: number;
  candidateId: string;
  selection?: boolean;
  pinned?: boolean;
}

export interface BudgetAccountRecord {
  logicalRunId: string;
  toolCallsUsed: number;
  repairRoundsUsed: number;
  activeMsUsed: number;
  nextToolSeq: number;
  nextWindowSeq: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IdempotencyOperationRecord {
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
}

export interface BudgetReservationRecord {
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
}

export interface ExecutionWindowRecord {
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
}

export interface ExecutionAttemptRecord {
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
}

export interface BudgetSnapshot {
  account: BudgetAccountRecord;
  reservedToolCalls: number;
  reservedActiveMs: number;
  remainingToolCalls: number;
  remainingRepairRounds: number;
  remainingActiveMs: number;
}

/// Apply D1 `reservedMs = min(OPERATION_WINDOW_MS, remainingActiveMs)`.
export function operationReservedMs(remainingActiveMs: number): number {
  return Math.min(
    BUDGET_LIMITS.OPERATION_WINDOW_MS,
    Math.max(0, remainingActiveMs),
  );
}

/// Apply D1 `providerTimeoutMs = min(remainingDurationMs(), reservedMs)`.
export function providerTimeoutMs(
  remainingDurationMs: number,
  reservedMs: number,
): number {
  return Math.max(0, Math.min(remainingDurationMs, reservedMs));
}

/// Apply D4 `actualMs = min(monotonicElapsedMs, reservedMs)`.
export function settledActualMs(
  monotonicElapsedMs: number,
  reservedMs: number,
): number {
  return Math.max(0, Math.min(monotonicElapsedMs, reservedMs));
}

export interface ReservationRequest {
  logicalRunId: string;
  stage: string;
  attempt: number;
  workerId: string;
  /// D3: persisted lease expiry; derived from PostgreSQL NOW() + LEASE_MS on
  /// the new durable paths. Legacy callers may pass a Date explicitly.
  leaseExpiresAt?: Date;
  reservedMs: number;
  /// Optional logical reservation identity for duplicate detection. When
  /// omitted, the repository allocates `(logicalRunId, stage, attempt, nextToolSeq)`.
  seq?: number;
  windowSeq?: number;
  /// D7 operation identity (application contract, NOT a SHA-256 fingerprint).
  operationId?: string;
  /// D7 SHA-256 payload fingerprint (64 lowercase hex chars).
  payloadFingerprint?: string;
}

export interface ReservationResult {
  account: BudgetAccountRecord;
  reservation: BudgetReservationRecord;
  window: ExecutionWindowRecord;
  operation?: IdempotencyOperationRecord;
}

export interface ReservationFinalization {
  logicalRunId: string;
  reservationId: string;
  workerId: string;
  outcome: string;
  actualMs: number;
  operationId?: string;
  payloadFingerprint?: string;
}

export interface ExecutionWindowRequest {
  logicalRunId: string;
  stage: string;
  attempt: number;
  workerId: string;
  reservedMs: number;
  operationId: string;
  payloadFingerprint: string;
  leaseExpiresAt?: Date;
}

export interface ExecutionWindowResult {
  account: BudgetAccountRecord;
  window: ExecutionWindowRecord;
  operation: IdempotencyOperationRecord;
}

export interface ExecutionWindowFinalization {
  logicalRunId: string;
  windowId: string;
  workerId: string;
  outcome: string;
  actualMs: number;
  operationId?: string;
  payloadFingerprint?: string;
}

export interface LeaseRenewalRequest {
  logicalRunId: string;
  workerId: string;
  /// Stage/attempt of the active attempt being renewed.
  stage?: string;
  attempt?: number;
  leaseExpiresAt?: Date;
  operationIds?: string[];
}

export interface LeaseRenewalResult {
  account: BudgetAccountRecord;
  attempt: ExecutionAttemptRecord | null;
  renewedWindows: number;
  renewedReservations: number;
  renewedOperations: number;
}

export interface OperationClaimRequest {
  logicalRunId: string;
  operationId: string;
  operationType: string;
  payloadFingerprint: string;
  workerId: string;
  stage?: string;
  attempt?: number;
}

export interface OperationDispatchRequest {
  logicalRunId: string;
  operationId: string;
  workerId: string;
  payloadFingerprint?: string;
}

export interface OperationSettlementRequest {
  logicalRunId: string;
  operationId: string;
  workerId: string;
  outcome: string;
  actualMs: number;
  payloadFingerprint?: string;
}

export interface OperationResult {
  operation: IdempotencyOperationRecord;
  account: BudgetAccountRecord;
  replayed: boolean;
}

export interface RepairRoundRequest {
  logicalRunId: string;
  /// Optional logical repair-operation identity. Repeated use of the same
  /// `(logicalRunId, operationId)` returns a `duplicate` result without
  /// incrementing the cumulative counter.
  operationId?: string;
  /// D7 SHA-256 payload fingerprint for the repair operation.
  payloadFingerprint?: string;
  stage?: string;
  attempt?: number;
  workerId?: string;
}

export type RepairRoundStatus =
  | 'accepted'
  | 'limit-reached'
  | 'duplicate'
  | 'conflict'
  | 'uncertain-operation'
  | 'invalid-ownership-or-state';

export interface RepairRoundResult {
  status: RepairRoundStatus;
  account: BudgetAccountRecord;
  operation?: IdempotencyOperationRecord;
}

export interface ExpiredLeaseRecovery {
  logicalRunId: string;
  now: Date;
}

export interface IdempotencyRecord {
  scope: string;
  ownerId: string;
  endpoint: string;
  idempotencyKey: string;
  runId: string | null;
  fingerprint: unknown;
  status: string;
  responseStatus: number | null;
  responseBody: unknown;
  resultRef: string | null;
  leaseExpiresAt: Date;
  workerId: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewIdempotencyRecord {
  ownerId: string;
  endpoint: string;
  idempotencyKey: string;
  runId?: string | null;
  fingerprint: unknown;
  /// Identifies the worker claiming or completing this scope; used for fencing.
  workerId: string;
  leaseExpiresAt: Date;
  expiresAt: Date;
}

export interface IdempotencyCompletion {
  scope: string;
  /// Worker fencing token; must match the current record owner.
  workerId: string;
  responseStatus: number;
  responseBody: unknown;
  resultRef?: string | null;
  leaseExpiresAt?: Date;
}

/// Error thrown when a versioned shortlist update loses an optimistic race.
export class ShortlistVersionConflictError extends Error {
  constructor(shortlistId: string) {
    super(`Shortlist version conflict: ${shortlistId}`);
    this.name = 'ShortlistVersionConflictError';
  }
}

/// Error thrown when an idempotency key is reused with a different fingerprint.
export class IdempotencyFingerprintConflictError extends Error {
  constructor(scope: string) {
    super(`Idempotency fingerprint conflict: ${scope}`);
    this.name = 'IdempotencyFingerprintConflictError';
  }
}

/// Error thrown when an operation is attempted by a worker whose fencing token
/// is not the current owner or whose lease has expired.
export class WorkerFenceError extends Error {
  constructor(reason: string) {
    super(`Worker fencing rejected: ${reason}`);
    this.name = 'WorkerFenceError';
  }
}

/// Error thrown when a budget limit rejects an operation before authorization.
export class BudgetLimitError extends Error {
  constructor(
    readonly limit: 'tool-calls' | 'repair-rounds' | 'active-ms',
    message: string,
  ) {
    super(message);
    this.name = 'BudgetLimitError';
  }
}

/// Error thrown when request arguments are outside the valid ledger domain.
export class InvalidLedgerRequestError extends Error {
  constructor(reason: string) {
    super(`Invalid ledger request: ${reason}`);
    this.name = 'InvalidLedgerRequestError';
  }
}
