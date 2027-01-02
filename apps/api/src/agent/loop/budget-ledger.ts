import {
  BUDGET_LIMITS,
  BUDGET_RESERVATION_OUTCOMES,
  LEDGER_LEASE,
  operationReservedMs,
  type BudgetSnapshot,
  BudgetLimitError,
} from '../../candidate-workflow/persistence.types.js';
import type { BudgetPersistenceRepository } from '../../candidate-workflow/repositories/budget-ledger.port.js';

/**
 * Application-level view of one logical run's durable execution budget.
 *
 * This is distinct from the USD `SpendLedger` in `observability/spend-cap.ts`:
 * the latter caps model spend per process, while this budget caps dispatched
 * tool calls (12), repair rounds (2) and active execution time (90,000 ms) for
 * one `logicalRunId` across stages and attempts.
 */
export interface BudgetSnapshotView {
  readonly logicalRunId: string;
  readonly toolCallsUsed: number;
  readonly reservedToolCalls: number;
  readonly remainingToolCalls: number;
  readonly repairRoundsUsed: number;
  readonly remainingRepairs: number;
  readonly activeMsUsed: number;
  readonly reservedActiveMs: number;
  readonly remainingActiveMs: number;
  readonly nextToolSeq: number;
  readonly nextWindowSeq: number;
}

export type BudgetOperationOutcome =
  (typeof BUDGET_RESERVATION_OUTCOMES)[keyof typeof BUDGET_RESERVATION_OUTCOMES];

export type BudgetLimitFailure = 'TOOL_CALLS' | 'TIMEOUT';

export interface BudgetToolLease {
  readonly reservationId: string;
  readonly seq: number;
  readonly windowSeq: number;
  readonly reservedMs: number;
  readonly snapshot: BudgetSnapshotView;
  /** Set when the persistence repository refused the reservation. */
  readonly limit: BudgetLimitFailure | null;
}

export interface BudgetWindowLease {
  readonly windowId: string;
  readonly reservedMs: number;
  readonly snapshot: BudgetSnapshotView;
  readonly limit: 'TIMEOUT' | null;
}

/**
 * The port `AgentLoop` consumes in ledger mode.
 *
 * All enforcement lives in the persistence repository behind this port;
 * `AgentLoop` never reads or mutates budget counters directly.
 */
export interface BudgetLedger {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly workerId: string;
  readonly initialBudget: BudgetSnapshotView;
  /** Monotonic remaining active duration (ms) available to this run. */
  remainingDurationMs(): number;
  /** Atomically reserve one tool dispatch + one linked execution window. */
  reserveToolCall(input: {
    readonly reservedMs: number;
  }): Promise<BudgetToolLease>;
  /** Record a tool dispatch's outcome and measured active duration. */
  finalizeReservation(input: {
    readonly reservationId: string;
    readonly outcome: BudgetOperationOutcome;
    readonly actualMs: number;
  }): Promise<void>;
  /** Atomically reserve one model-call execution window (0 tool calls). */
  reserveExecutionWindow(input: {
    readonly reservedMs: number;
  }): Promise<BudgetWindowLease>;
  /** Record a model call's outcome and measured active duration. */
  finalizeExecutionWindow(input: {
    readonly windowId: string;
    readonly outcome: BudgetOperationOutcome;
    readonly actualMs: number;
  }): Promise<void>;
  /** Atomically consume one repair round before sending a repair prompt. */
  incrementRepairRound(input: {
    readonly operationId: string;
  }): Promise<
    | 'accepted'
    | 'duplicate'
    | 'limit-reached'
    | 'conflict'
    | 'uncertain-operation'
    | 'invalid-ownership-or-state'
  >;
  /** Read the authoritative cumulative snapshot (with lazy lease recovery). */
  snapshot(): Promise<BudgetSnapshotView>;
}

function toSnapshotView(
  logicalRunId: string,
  snapshot: BudgetSnapshot,
): BudgetSnapshotView {
  return {
    logicalRunId,
    toolCallsUsed: snapshot.account.toolCallsUsed,
    reservedToolCalls: snapshot.reservedToolCalls,
    remainingToolCalls: snapshot.remainingToolCalls,
    repairRoundsUsed: snapshot.account.repairRoundsUsed,
    remainingRepairs: snapshot.remainingRepairRounds,
    activeMsUsed: snapshot.account.activeMsUsed,
    reservedActiveMs: snapshot.reservedActiveMs,
    remainingActiveMs: snapshot.remainingActiveMs,
    nextToolSeq: snapshot.account.nextToolSeq,
    nextWindowSeq: snapshot.account.nextWindowSeq,
  };
}

export interface RepositoryBudgetLedgerOptions {
  readonly repository: BudgetPersistenceRepository;
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly workerId: string;
  /**
   * Remaining active duration of the current run (ms), injected by the caller.
   * When omitted, the durable remaining-active-ms snapshot is authoritative.
   */
  readonly remainingDurationMs?: () => number;
  /** Wall clock used to derive persisted lease expiries. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * Adapts the C2-B `BudgetPersistenceRepository` to the application-level port.
 *
 * No persistence semantics are reimplemented here: every counter, lease,
 * fencing check, recovery and idempotency decision is made by the repository.
 */
export class RepositoryBudgetLedger implements BudgetLedger {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly workerId: string;
  readonly initialBudget: BudgetSnapshotView;

  private readonly repository: BudgetPersistenceRepository;
  private readonly remainingDurationProvider: (() => number) | undefined;
  private readonly now: () => number;
  private current: BudgetSnapshotView;

  private constructor(
    options: RepositoryBudgetLedgerOptions,
    initial: BudgetSnapshotView,
  ) {
    this.repository = options.repository;
    this.logicalRunId = options.logicalRunId;
    this.stage = options.stage;
    this.attempt = options.attempt;
    this.workerId = options.workerId;
    this.remainingDurationProvider = options.remainingDurationMs;
    this.now = options.now ?? (() => Date.now());
    this.initialBudget = initial;
    this.current = initial;
  }

  /** Creates the account and one fenced execution attempt for this stage. */
  static async open(
    options: RepositoryBudgetLedgerOptions,
  ): Promise<RepositoryBudgetLedger> {
    await options.repository.getOrCreateAccount(options.logicalRunId);
    await options.repository.createAttempt({
      logicalRunId: options.logicalRunId,
      stage: options.stage,
      attempt: options.attempt,
      workerId: options.workerId,
      leaseExpiresAt: new Date(
        (options.now?.() ?? Date.now()) + LEDGER_LEASE.LEASE_MS,
      ),
    });
    const snapshot = await options.repository.snapshot(options.logicalRunId);

    if (snapshot === null) {
      throw new Error('BudgetAccount missing after creation');
    }

    return new RepositoryBudgetLedger(
      options,
      toSnapshotView(options.logicalRunId, snapshot),
    );
  }

  remainingDurationMs(): number {
    const injected = this.remainingDurationProvider?.();

    return Math.max(
      0,
      Math.min(
        this.current.remainingActiveMs,
        injected === undefined ? Number.MAX_SAFE_INTEGER : injected,
      ),
    );
  }

  async reserveToolCall(input: {
    readonly reservedMs: number;
  }): Promise<BudgetToolLease> {
    const remaining = await this.refresh();
    const reservedMs = Math.max(
      1,
      Math.min(
        input.reservedMs,
        operationReservedMs(remaining.remainingActiveMs),
      ),
    );

    if (remaining.remainingActiveMs <= 0) {
      return {
        reservationId: '',
        seq: remaining.nextToolSeq,
        windowSeq: remaining.nextWindowSeq,
        reservedMs,
        snapshot: remaining,
        limit: 'TIMEOUT',
      };
    }

    try {
      const result = await this.repository.reserveToolCall({
        logicalRunId: this.logicalRunId,
        stage: this.stage,
        attempt: this.attempt,
        workerId: this.workerId,
        reservedMs,
      });
      this.current = toSnapshotView(this.logicalRunId, {
        ...(await this.repository.snapshot(this.logicalRunId))!,
      });

      return {
        reservationId: result.reservation.reservationId,
        seq: result.reservation.seq,
        windowSeq: result.window.seq,
        reservedMs: result.window.reservedMs,
        snapshot: this.current,
        limit: null,
      };
    } catch (error) {
      if (error instanceof BudgetLimitError) {
        const snapshot = await this.refresh();

        return {
          reservationId: '',
          seq: snapshot.nextToolSeq,
          windowSeq: snapshot.nextWindowSeq,
          reservedMs,
          snapshot,
          limit: error.limit === 'active-ms' ? 'TIMEOUT' : 'TOOL_CALLS',
        };
      }

      throw error;
    }
  }

  async finalizeReservation(input: {
    readonly reservationId: string;
    readonly outcome: BudgetOperationOutcome;
    readonly actualMs: number;
  }): Promise<void> {
    await this.repository.finalizeReservation({
      logicalRunId: this.logicalRunId,
      reservationId: input.reservationId,
      workerId: this.workerId,
      outcome: input.outcome,
      actualMs: input.actualMs,
    });
    await this.refresh();
  }

  async reserveExecutionWindow(input: {
    readonly reservedMs: number;
  }): Promise<BudgetWindowLease> {
    const remaining = await this.refresh();
    const reservedMs = Math.max(
      1,
      Math.min(
        input.reservedMs,
        operationReservedMs(remaining.remainingActiveMs),
      ),
    );

    if (remaining.remainingActiveMs <= 0) {
      return {
        windowId: '',
        reservedMs,
        snapshot: remaining,
        limit: 'TIMEOUT',
      };
    }

    try {
      const result = await this.repository.reserveExecutionWindow({
        logicalRunId: this.logicalRunId,
        stage: this.stage,
        attempt: this.attempt,
        workerId: this.workerId,
        reservedMs,
        operationId: `model-${crypto.randomUUID()}`,
        payloadFingerprint: '0'.repeat(64),
      });
      this.current = toSnapshotView(this.logicalRunId, {
        ...(await this.repository.snapshot(this.logicalRunId))!,
      });

      return {
        windowId: result.window.id,
        reservedMs: result.window.reservedMs,
        snapshot: this.current,
        limit: null,
      };
    } catch (error) {
      if (error instanceof BudgetLimitError) {
        const snapshot = await this.refresh();

        return {
          windowId: '',
          reservedMs,
          snapshot,
          limit: 'TIMEOUT',
        };
      }

      throw error;
    }
  }

  async finalizeExecutionWindow(input: {
    readonly windowId: string;
    readonly outcome: BudgetOperationOutcome;
    readonly actualMs: number;
  }): Promise<void> {
    await this.repository.finalizeExecutionWindow({
      logicalRunId: this.logicalRunId,
      windowId: input.windowId,
      workerId: this.workerId,
      outcome: input.outcome,
      actualMs: input.actualMs,
    });
    await this.refresh();
  }

  async incrementRepairRound(input: {
    readonly operationId: string;
  }): Promise<
    | 'accepted'
    | 'duplicate'
    | 'limit-reached'
    | 'conflict'
    | 'uncertain-operation'
    | 'invalid-ownership-or-state'
  > {
    const result = await this.repository.incrementRepairRound({
      logicalRunId: this.logicalRunId,
      operationId: input.operationId,
      stage: this.stage,
      attempt: this.attempt,
      workerId: this.workerId,
    });
    this.current = toSnapshotView(this.logicalRunId, {
      ...(await this.repository.snapshot(this.logicalRunId))!,
    });

    return result.status;
  }

  async snapshot(): Promise<BudgetSnapshotView> {
    return this.refresh();
  }

  /** Bounded by the ratified D1 operation-window constant. */
  operationReservedMs(): number {
    return operationReservedMs(this.current.remainingActiveMs);
  }

  /** The ratified maximum active duration of one logical run. */
  static get maxActiveMs(): number {
    return BUDGET_LIMITS.MAX_ACTIVE_MS;
  }

  private async refresh(): Promise<BudgetSnapshotView> {
    const snapshot = await this.repository.snapshot(this.logicalRunId);

    if (snapshot === null) {
      throw new Error('BudgetAccount missing');
    }

    this.current = toSnapshotView(this.logicalRunId, snapshot);

    return this.current;
  }
}
