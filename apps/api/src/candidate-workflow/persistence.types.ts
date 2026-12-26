/// Domain types for the C2-A additive persistence foundation and C2-B budget ledger.
///
/// These are persistence records and ledger result types, not HTTP or
/// state-machine policy. Vocabulary values are plain strings until later tasks
/// freeze the state machines; this task does not introduce reasoning
/// validators, TTL policy or pin semantics.

export const BUDGET_LIMITS = {
  MAX_TOOL_CALLS: 12,
  MAX_REPAIR_ROUNDS: 2,
  MAX_ACTIVE_MS: 90_000,
} as const;

export const BUDGET_RESERVATION_OUTCOMES = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  TIMEOUT: 'timeout',
  INVALID_ARGUMENTS: 'invalid-arguments',
  INTERRUPTED: 'interrupted',
} as const;

export type BudgetReservationOutcome =
  (typeof BUDGET_RESERVATION_OUTCOMES)[keyof typeof BUDGET_RESERVATION_OUTCOMES];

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

export interface ReservationRequest {
  logicalRunId: string;
  stage: string;
  attempt: number;
  workerId: string;
  leaseExpiresAt: Date;
  reservedMs: number;
  /// Optional logical reservation identity for duplicate detection. When
  /// omitted, the repository allocates `(logicalRunId, stage, attempt, nextToolSeq)`.
  seq?: number;
  windowSeq?: number;
}

export interface ReservationResult {
  account: BudgetAccountRecord;
  reservation: BudgetReservationRecord;
  window: ExecutionWindowRecord;
}

export interface ReservationFinalization {
  logicalRunId: string;
  reservationId: string;
  workerId: string;
  outcome: string;
  actualMs: number;
}

export interface RepairRoundRequest {
  logicalRunId: string;
  /// Optional logical repair-operation identity. Repeated use of the same
  /// `(logicalRunId, operationId)` returns a `duplicate` result without
  /// incrementing the cumulative counter.
  operationId?: string;
  stage?: string;
  attempt?: number;
  workerId?: string;
}

export type RepairRoundStatus =
  'accepted' | 'limit-reached' | 'duplicate' | 'invalid-ownership-or-state';

export interface RepairRoundResult {
  status: RepairRoundStatus;
  account: BudgetAccountRecord;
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
