/// Domain types for the C2-A additive persistence foundation.
///
/// These are persistence records, not service-layer policy. Vocabulary values
/// are plain strings until later tasks freeze the state machines; this task
/// does not introduce reasoning validators, TTL policy or pin semantics.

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

export interface ReservationRequest {
  logicalRunId: string;
  stage: string;
  attempt: number;
  workerId: string;
  leaseExpiresAt: Date;
  reservedMs: number;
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
  stage: string;
  attempt: number;
  workerId: string;
}

export interface ExpiredLeaseRecovery {
  logicalRunId: string;
  now: Date;
  workerId: string;
  recoveryWorkerId: string;
  leaseExpiresAt: Date;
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
  leaseExpiresAt: Date;
  expiresAt: Date;
}

export interface IdempotencyCompletion {
  scope: string;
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
