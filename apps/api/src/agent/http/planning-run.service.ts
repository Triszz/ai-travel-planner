import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';

import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import { PrismaBudgetPersistenceRepository } from '../../candidate-workflow/repositories/prisma/prisma-budget.persistence.js';
import { PrismaIdempotencyRepository } from '../../candidate-workflow/repositories/prisma/prisma-idempotency.repository.js';
import type { BudgetPersistenceRepository } from '../../candidate-workflow/repositories/budget-ledger.port.js';
import type { IdempotencyRepository } from '../../candidate-workflow/repositories/idempotency.port.js';
import {
  canonicalJson,
  idempotencyScope,
} from '../../candidate-workflow/repositories/prisma/prisma-mappers.js';
import {
  IdempotencyFingerprintConflictError,
  LEDGER_LEASE,
  WorkerFenceError,
} from '../../candidate-workflow/persistence.types.js';
import {
  IdempotencyBindConflictError,
  PlanningRunTransactionAbortError,
} from './planning-run.transaction.js';
import type { TelemetryRecorder } from '../../observability/recorder.js';
import { systemClock, type Clock } from '../../common/clock.js';
import { vietnamDateOf } from '../../plans/domain/schedule-rules.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { PlanningRunRepository } from '../../planning-runs/planning-run.repository.js';
import { PrismaPlanningRunRepository } from '../../planning-runs/prisma-planning-run.repository.js';
import {
  buildParticipantAliases,
  resolveParticipantAlias,
  type ParticipantAliases,
} from '../domain/member-aliases.js';
import { holidayContextLine } from '../domain/holiday-context.js';
import { spendingLimitLine } from '../domain/spending-limit.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import type { ToolContext } from '../tools/tool.js';
import type { AgentReferenceData } from './reference-data.js';
import type { PlanningRunInput } from './planning-run.request.js';
import {
  TrustedRequestContextBuilder,
  type TrustedPlanningContext,
} from './trusted-request-context.js';

/**
 * One private planning run.
 *
 * The run is **synchronous and stateless**: the draft is returned to the caller
 * and stored nowhere, so it is visible only to the requesting user. There is no
 * run id to retrieve later; the private plan is created when the user accepts
 * the draft, and published only at Save.
 *
 * The group is decided here from the session and the store, never from the
 * request body: a body `groupId` must match a group the caller is an active
 * member of, or the run is refused. The same verified context (identity,
 * group budget, member caps) then reaches the agent loop, every tool, and the
 * draft validator.
 */

export interface PlanningRunView {
  readonly runId: string;
  readonly status: 'completed' | 'incomplete' | 'failed';
  readonly draft: Record<string, unknown> | null;
  readonly warnings: readonly string[];
  readonly limitReached: string | null;
  readonly toolCalls: number;
  readonly repairRounds: number;
  readonly validated: boolean;
  /** True when the response is a replay of a completed logical run. */
  readonly replayed?: boolean;
}

/**
 * HTTP identity of a planning-request retry.
 *
 * `Idempotency-Key` follows the existing `IdempotencyRecord` scope
 * `JSON.stringify([ownerUserId, endpoint, key])` used by the frozen candidate
 * workflow contract (§5). It is not a `logicalRunId`: the server alone decides
 * the run id, and the persisted claim is what binds retries to it.
 */
export const PLANNING_RUN_IDEMPOTENCY_ENDPOINT = 'POST /api/v1/planning-runs';
export const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;

export interface PlanningRunDependencies {
  readonly groups: GroupStore;
  /**
   * The production idempotency repository that owns the server-side binding
   * from an authenticated `(owner, endpoint, Idempotency-Key)` claim to one
   * logical `PlanningRun` identity across retries and process restarts.
   * Absent only for direct unit callers that inject their own `loopFor`; the
   * HTTP composition always provides the Prisma-backed repository.
   */
  readonly idempotency?: IdempotencyRepository;
  /** The HTTP endpoint name used in the idempotency scope. */
  readonly idempotencyEndpoint?: string;
  /**
   * The agent's local reference data (weather, travel matrix).
   *
   * Optional so a direct caller without it keeps working; the HTTP
   * composition always passes it. When it is absent or has no weather, the
   * prompt simply carries no holiday notice.
   */
  readonly referenceData?: () => Promise<AgentReferenceData>;
  readonly loopFor: (
    groupId: string | null,
    identity?: {
      readonly runId: string;
      readonly requestId: string;
      readonly userId: string;
      readonly groupId: string | null;
    },
    execution?: {
      readonly stage: 'COLLECTION' | 'SCHEDULE';
      readonly attempt: number;
      readonly workerId?: string;
      readonly collection?: boolean;
      readonly activeAliases?: readonly string[];
    },
  ) => AgentLoop | Promise<AgentLoop>;
  /**
   * The production durable ledger repository. Absent only for direct unit
   * callers that inject their own `loopFor`; the HTTP composition always
   * provides the Prisma-backed repository.
   */
  readonly budgetRepository?: BudgetPersistenceRepository;
  /** Server-owned worker id minting, one per stage attempt. */
  readonly nextWorkerId?: () => string;
  /**
   * Opens one Prisma transaction for B3a claim -> PlanningRun -> guarded bind.
   * Injected from the shared `PrismaClientProvider` when the host has a
   * configured database; absent only for direct unit callers or DB-free test
   * harnesses using in-memory repositories.
   */
  readonly runTransaction?: <T>(
    work: (client: unknown) => Promise<T>,
  ) => Promise<T>;
  /** Optional injected wall clock for deterministic lease expiry in tests. */
  readonly now?: () => number;
  /** Decides the planning date (`asOf`) of a run. */
  readonly clock?: Clock;
  /** Telemetry for pre-run / initialization outcomes. */
  readonly telemetry?: TelemetryRecorder;
  /**
   * Records who started the run.
   *
   * A run id is returned to the client and kept on a problem report, so the
   * server must be able to answer "whose run is this?" later without trusting
   * the caller. This is that record.
   */
  readonly runs: PlanningRunRepository;
}

function idempotencyProblem(
  status: number,
  type: string,
  code: string,
  detail: string,
): ProblemDetailsException {
  return new ProblemDetailsException({
    status,
    type,
    code,
    title:
      status === 409
        ? 'Conflict'
        : status === 503
          ? 'Service Unavailable'
          : 'Bad Request',
    detail,
  });
}

/**
 * The tool context of a run: only what the verified context can prove.
 *
 * `amountVnd` is set for an individual request with its own amount, and absent
 * otherwise. A group request carries no amount at all, so the group's persisted
 * total is the only budget the rules can see.
 *
 * `asOf` is the Vietnam date the planning happens on, never the trip date.
 */
export function toolContextOf(
  context: TrustedPlanningContext,
  requestId: string,
  asOf: string,
): ToolContext {
  return {
    userId: context.userId,
    groupId: context.groupId,
    requestId,
    dates: [...context.dates],
    hours: { from: context.hoursFrom, to: context.hoursTo },
    startingPoint: context.startingPoint,
    asOf,
    ...(context.amountVnd === null ? {} : { amountVnd: context.amountVnd }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Maps with non-string keys (the collection `provenance` and
 * `eligibilityByPlace` maps) serialize as `{}` in JSON. Convert top-level
 * `Map` values to plain keyed objects so the HTTP response carries real
 * provenance instead of two empty objects, while leaving all other draft
 * shapes untouched.
 */
export function jsonSafeDraft(
  draft: Record<string, unknown>,
): Record<string, unknown> {
  const entries = Object.entries(draft).map(([key, value]) => [
    key,
    value instanceof Map
      ? Object.fromEntries(
          [...value.entries()].map(([mapKey, mapValue]) => [
            String(mapKey),
            mapValue,
          ]),
        )
      : value,
  ]);

  return Object.fromEntries(entries);
}

/**
 * The draft with every participant alias replaced by its user id.
 *
 * The agent and its rules speak aliases (`me`, `m1`, ...), but a stored plan
 * and the budget calculator speak user ids: a draft that still says `me` makes
 * the cost preview and Save fail with `member-not-active`. An alias that does
 * not resolve is left as it is, so a bad draft stays visibly bad instead of
 * silently dropping a member. The input is never mutated.
 */
export function resolveDraftMembers(
  draft: Record<string, unknown>,
  aliases: ParticipantAliases,
): Record<string, unknown> {
  if (!Array.isArray(draft.days)) {
    return draft;
  }

  const resolveItem = (item: unknown): unknown => {
    if (!isRecord(item) || !Array.isArray(item.memberIds)) {
      return item;
    }

    return {
      ...item,
      memberIds: item.memberIds.map((id: unknown) =>
        typeof id === 'string'
          ? (resolveParticipantAlias(aliases, id) ?? id)
          : id,
      ),
    };
  };

  const resolveStop = (stop: unknown): unknown => {
    if (!isRecord(stop) || !Array.isArray(stop.selectedItems)) {
      return stop;
    }

    return { ...stop, selectedItems: stop.selectedItems.map(resolveItem) };
  };

  const resolveDay = (day: unknown): unknown => {
    if (!isRecord(day) || !Array.isArray(day.stops)) {
      return day;
    }

    return { ...day, stops: day.stops.map(resolveStop) };
  };

  return { ...draft, days: draft.days.map(resolveDay) };
}

interface ExecutionSpanOptions {
  readonly telemetry: TelemetryRecorder;
  readonly runId: string;
  readonly requestId: string;
  readonly errorCode: string;
}

/**
 * Emits one approved telemetry event for an outcome that occurs before or
 * outside `AgentLoop.runLedger`. No new event name or persisted field is used.
 */
function emitExecutionOutcome(options: ExecutionSpanOptions): void {
  options.telemetry.emit('run.failed', {
    runId: options.runId,
    requestId: options.requestId,
    errorCode: options.errorCode,
  });
}

export class PlanningRunService {
  private readonly contextBuilder: TrustedRequestContextBuilder;
  private readonly logger = new Logger(PlanningRunService.name);

  /**
   * A terminal response recorded for idempotent replay.
   *
   * Only a genuine provider failure is a 502 HTTP problem; a budget limit
   * keeps its documented `incomplete`/`failed` `PlanningRunView` so retry
   * budgets and warnings remain truthfully replayable.
   */
  private static durableCompletionProblem(
    reason: 'fenced' | 'unavailable',
  ): ProblemDetailsException {
    if (reason === 'fenced') {
      return idempotencyProblem(
        409,
        'idempotency-in-progress',
        'IDEMPOTENCY_IN_PROGRESS',
        'A request with this Idempotency-Key is currently in progress.',
      );
    }

    return new ProblemDetailsException({
      status: 503,
      type: 'durable-ledger-unavailable',
      code: 'DURABLE_LEDGER_UNAVAILABLE',
      title: 'Service Unavailable',
      detail:
        'The durable idempotency completion could not be confirmed. No successful result was reported.',
    });
  }

  /**
   * Confirms durable completion, or fails closed using only existing contract
   * status codes. A locked re-read resolves a genuinely completed operation
   * (canonical replay) or a fencing conflict; any remaining uncertainty is a
   * 503 DURABLE_LEDGER_UNAVAILABLE and never a successful response.
   */
  private async confirmDurableCompletion(
    idempotency: IdempotencyRepository,
    scope: string,
    expected: {
      readonly workerId: string;
      readonly responseStatus: number;
      readonly responseBody: unknown;
      readonly runId: string;
    },
  ): Promise<PlanningRunView | null> {
    try {
      await idempotency.complete({
        scope,
        workerId: expected.workerId,
        responseStatus: expected.responseStatus,
        responseBody: expected.responseBody,
        resultRef: expected.runId,
      });
      return null;
    } catch (error) {
      if (error instanceof WorkerFenceError) {
        throw PlanningRunService.durableCompletionProblem('fenced');
      }
      let recorded: Awaited<ReturnType<IdempotencyRepository['findByScope']>>;
      try {
        recorded = await this.withTransaction(async (tx) =>
          idempotency.lockByScope(tx, scope),
        );
      } catch {
        throw PlanningRunService.durableCompletionProblem('unavailable');
      }
      if (
        recorded !== null &&
        recorded.status === 'completed' &&
        recorded.responseStatus === expected.responseStatus &&
        this.sameCompletedBody(recorded.responseBody, expected.responseBody) &&
        recorded.resultRef === expected.runId
      ) {
        if (isRecord(recorded.responseBody)) {
          const saved = recorded.responseBody;
          if (saved.status === 502 && saved.code === 'AGENT_RUN_FAILED') {
            throw new ProblemDetailsException({
              status: 502,
              type:
                typeof saved.type === 'string'
                  ? saved.type
                  : 'agent-run-failed',
              code: 'AGENT_RUN_FAILED',
              title:
                typeof saved.title === 'string' ? saved.title : 'Bad Gateway',
              detail:
                typeof saved.detail === 'string'
                  ? saved.detail
                  : 'The agent run failed and produced no usable draft.',
            });
          }
          if (typeof saved.runId === 'string') {
            return {
              ...(saved as unknown as PlanningRunView),
              runId: recorded.resultRef,
              replayed: true,
            };
          }
        }
      }
      if (error instanceof WorkerFenceError) {
        throw PlanningRunService.durableCompletionProblem('fenced');
      }
      throw PlanningRunService.durableCompletionProblem('unavailable');
    }
  }

  private sameCompletedBody(recorded: unknown, expected: unknown): boolean {
    return canonicalJson(recorded) === canonicalJson(expected);
  }

  private async withTransaction<T>(
    work: (client: unknown) => Promise<T>,
  ): Promise<T> {
    if (typeof this.deps.runTransaction === 'function') {
      try {
        return await this.deps.runTransaction(work);
      } catch (error) {
        if (
          error instanceof ProblemDetailsException ||
          error instanceof IdempotencyBindConflictError ||
          error instanceof PlanningRunTransactionAbortError ||
          error instanceof IdempotencyFingerprintConflictError ||
          this.deps.idempotency instanceof PrismaIdempotencyRepository ||
          this.deps.runs instanceof PrismaPlanningRunRepository ||
          this.deps.budgetRepository instanceof
            PrismaBudgetPersistenceRepository
        ) {
          throw error;
        }
        // Only a missing DATABASE_URL in a DB-free in-memory harness may fall
        // back to the in-memory path. Any other transaction failure — including
        // an insert or bind error — must propagate and roll back the whole B3a
        // transaction.
        if (
          error instanceof Error &&
          error.message.includes('Missing required configuration: DATABASE_URL')
        ) {
          return work(undefined);
        }
        throw error;
      }
    }
    if (typeof this.deps.budgetRepository?.inTransaction === 'function') {
      return this.deps.budgetRepository.inTransaction(work);
    }
    if (this.deps.telemetry) {
      emitExecutionOutcome({
        telemetry: this.deps.telemetry,
        runId: 'unbound',
        requestId: 'unbound',
        errorCode: 'LEDGER_REJECTED',
      });
    }
    throw new ProblemDetailsException({
      status: 503,
      type: 'durable-ledger-unavailable',
      code: 'DURABLE_LEDGER_UNAVAILABLE',
      title: 'Service Unavailable',
      detail:
        'The durable execution budget could not be initialized. No model or tool work was started.',
    });
  }

  private static failureProblem(detail?: string): ProblemDetailsException {
    return new ProblemDetailsException({
      status: 502,
      type: 'agent-run-failed',
      code: 'AGENT_RUN_FAILED',
      title: 'Bad Gateway',
      detail: detail ?? 'The agent run failed and produced no usable draft.',
    });
  }

  private static hasNoUsableDraft(
    result: Awaited<ReturnType<AgentLoop['run']>>,
  ): boolean {
    return result.status === 'failed' && result.draft === null;
  }

  constructor(private readonly deps: PlanningRunDependencies) {
    this.contextBuilder = new TrustedRequestContextBuilder(deps.groups);
  }

  async run(
    userId: string,
    input: PlanningRunInput,
    options: {
      /** Authenticated `Idempotency-Key` header; never a `logicalRunId`. */
      readonly idempotencyKey?: string;
    } = {},
  ): Promise<PlanningRunView> {
    // The one place that decides the run's group: membership is read from the
    // store, and the caller's identity from the session, never from the body.
    const trusted = await this.contextBuilder.build(userId, input);

    const key = options.idempotencyKey;
    const idempotency = this.deps.idempotency;
    const endpoint =
      this.deps.idempotencyEndpoint ?? PLANNING_RUN_IDEMPOTENCY_ENDPOINT;

    if (key !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw idempotencyProblem(
        400,
        'invalid-idempotency-key',
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key must contain 1 to 128 printable ASCII characters.',
      );
    }

    let runId: string;
    let requestId: string;
    let attempt: number;
    let workerId = this.deps.nextWorkerId?.() ?? randomUUID();
    let scope: string | undefined;
    if (key !== undefined) {
      scope = idempotencyScope(trusted.userId, endpoint, key);
    }
    let now = new Date();
    if (typeof this.deps.now === 'function') {
      now = new Date(this.deps.now());
    }

    if (idempotency !== undefined && key !== undefined) {
      // The claim is the server-owned retry binding: the key is scoped to the
      // authenticated user and endpoint, and its `runId` is the single logical
      // run identity reused across retries and stages. A duplicate claim with
      // different request fields is rejected by the repository's fingerprint
      // check, never silently remapped to a new budget.
      const fingerprint = {
        prompt: input.prompt,
        date: input.date,
        groupId: input.groupId,
        hoursFrom: input.hoursFrom,
        hoursTo: input.hoursTo,
        startingPoint: input.startingPoint,
        amountVnd: input.amountVnd,
      };
      const leaseExpiresAt = new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
      const initialClaim = {
        ownerId: trusted.userId,
        endpoint,
        idempotencyKey: key,
        // B3a step 1: never reference a PlanningRun before it exists.
        runId: null,
        fingerprint,
        workerId,
        leaseExpiresAt,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      };
      const claimScope = idempotencyScope(trusted.userId, endpoint, key);
      let inFlight: Awaited<ReturnType<IdempotencyRepository['claim']>>;
      try {
        inFlight = await this.withTransaction(async (tx) => {
          // B3a step 1: claim (or read an existing record) on the shared tx.
          const claim = await idempotency.claim(initialClaim, tx);

          if (claim.status === 'completed' && claim.resultRef !== null) {
            return claim;
          }
          if (claim.status === 'in-progress') {
            const leaseStillLive =
              new Date(claim.leaseExpiresAt).getTime() > now.getTime();
            if (leaseStillLive && claim.workerId !== workerId) {
              throw idempotencyProblem(
                409,
                'idempotency-in-progress',
                'IDEMPOTENCY_IN_PROGRESS',
                'A request with this Idempotency-Key is currently in progress.',
              );
            }
            const reclaimed = leaseStillLive
              ? claim
              : await idempotency.reclaimExpiredLease(
                  claimScope,
                  leaseExpiresAt,
                  workerId,
                  tx,
                );
            if (reclaimed === null) {
              throw idempotencyProblem(
                409,
                'idempotency-in-progress',
                'IDEMPOTENCY_IN_PROGRESS',
                'A request with this Idempotency-Key is currently in progress.',
              );
            }
            // A reclaimed operation already has its bound runId; never
            // create a second PlanningRun for it.
            if ((reclaimed.resultRef ?? reclaimed.runId) !== null) {
              return reclaimed;
            }
          }

          // B3a step 2: create the PlanningRun on the same transaction client.
          const newRunId = randomUUID();
          await this.deps.runs.record(
            {
              runId: newRunId,
              ownerId: trusted.userId,
              groupId: trusted.groupId,
              createdAt: now,
            },
            tx,
          );

          // B3a step 3-4: guarded bind; exactly one row must be updated.
          const boundRows = await idempotency.bindRunId(
            claimScope,
            newRunId,
            workerId,
            tx,
          );
          if (!boundRows) {
            throw new IdempotencyBindConflictError(claimScope);
          }

          const bound = await idempotency.lockByScope(tx, claimScope);
          if (bound === null) {
            throw new PlanningRunTransactionAbortError(
              'claimed idempotency record disappeared',
            );
          }
          if (bound.runId !== newRunId) {
            throw new PlanningRunTransactionAbortError(
              'claimed idempotency record bound to an unexpected run',
            );
          }
          // B3a step 5: returning commits claim + PlanningRun + bind atomically.
          return bound;
        });
      } catch (error) {
        if (error instanceof IdempotencyFingerprintConflictError) {
          throw idempotencyProblem(
            409,
            'idempotency-key-reused',
            'IDEMPOTENCY_KEY_REUSED',
            'The Idempotency-Key has already been used for a different request.',
          );
        }
        if (
          error instanceof IdempotencyBindConflictError ||
          error instanceof PlanningRunTransactionAbortError
        ) {
          throw idempotencyProblem(
            409,
            'idempotency-in-progress',
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is currently in progress.',
          );
        }
        throw error;
      }

      let bound = inFlight;

      if (bound.status === 'completed' && bound.resultRef !== null) {
        const saved = bound.responseBody;

        if (
          isRecord(saved) &&
          saved.status === 502 &&
          saved.code === 'AGENT_RUN_FAILED'
        ) {
          throw new ProblemDetailsException({
            status: 502,
            type:
              typeof saved.type === 'string' ? saved.type : 'agent-run-failed',
            code: 'AGENT_RUN_FAILED',
            title:
              typeof saved.title === 'string' ? saved.title : 'Bad Gateway',
            detail:
              typeof saved.detail === 'string'
                ? saved.detail
                : 'The agent run failed and produced no usable draft.',
          });
        }

        if (isRecord(saved) && typeof saved.runId === 'string') {
          return {
            ...(saved as unknown as PlanningRunView),
            runId: bound.resultRef,
            replayed: true,
          };
        }
      }

      // A bound logical run is created inside the atomic B3a transaction or
      // by the single worker that reclaimed an expired lease. The record stays
      // `in-progress` until the run finishes so the final response is the one
      // cached for replay, not an intermediate binding.
      const boundRunId = bound.resultRef ?? bound.runId;
      if (boundRunId === null) {
        throw idempotencyProblem(
          409,
          'idempotency-in-progress',
          'IDEMPOTENCY_IN_PROGRESS',
          'A request with this Idempotency-Key is currently in progress.',
        );
      }
      runId = boundRunId;
      if (!(await this.deps.runs.isOwnedBy(runId, trusted.userId))) {
        throw new IdempotencyBindConflictError(scope!);
      }

      // A claimed run's budget state is authoritative; the monotonic attempt
      // comes from the durable attempt rows of that run, never from the HTTP
      // request. Ensure the durable account exists before reading its attempts
      // (RepositoryBudgetLedger.open calls getOrCreateAccount only later, when
      // loopFor runs); the INSERT is idempotent under ON CONFLICT DO NOTHING
      // and never resets an existing account. An expired prior attempt is
      // recovered first, and a live attempt held by another worker refuses
      // concurrent takeover.
      try {
        await this.deps.budgetRepository!.getOrCreateAccount(runId);
        attempt = await this.deps.budgetRepository!.nextCollectionAttempt({
          logicalRunId: runId,
          workerId,
          now,
        });
      } catch (error) {
        if (error instanceof WorkerFenceError) {
          throw idempotencyProblem(
            409,
            'idempotency-in-progress',
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is currently in progress.',
          );
        }
        if (error instanceof ProblemDetailsException && error.status === 503) {
          // The B3a creation transaction could not be opened. Keep the
          // LEDGER_REJECTED run.failed telemetry contract emitted by the
          // ledger-open failure path, exactly once.
          if (this.deps.telemetry) {
            emitExecutionOutcome({
              telemetry: this.deps.telemetry,
              runId,
              requestId: runId,
              errorCode: 'LEDGER_REJECTED',
            });
          }
          this.logger.warn(
            `run ${runId} status=failed limit=LEDGER_REJECTED stage=COLLECTION reason=TransactionUnavailable`,
          );
        }
        throw error;
      }
    } else {
      // Direct unit callers that inject loopFor without a durable idempotency
      // repository (holiday/ledger unit harnesses) are outside the HTTP
      // boundary. POST /api/v1/planning-runs always rejects a missing or
      // malformed key before reaching this service.
      runId = randomUUID();
      attempt = 1;
    }

    requestId = runId;
    const context = toolContextOf(
      trusted,
      requestId,
      vietnamDateOf((this.deps.clock ?? systemClock).now().toISOString())!,
    );

    // Recorded before the loop runs, so a run that is reported later can be
    // proved to belong to this member. A failure to record is not ignored:
    // a run whose owner is unknown could not be read back safely.
    await this.deps.runs.record({
      runId,
      ownerId: trusted.userId,
      groupId: trusted.groupId,
      createdAt: now,
    });

    // The tools and the rules speak participant aliases (`me`, `m1`, ...), so
    // the run states the mapping instead of leaving the model to guess it: a
    // plan that names the wrong alias is `NO_ITEM` for someone who never chose.
    // `trusted.members` holds active members only, so each is aliased.
    const aliasMap = buildParticipantAliases(
      trusted.userId,
      trusted.members.map((member) => ({
        userId: member.userId,
        status: 'active',
      })),
    );
    const aliases = [...aliasMap]
      .sort(([left], [right]) =>
        left === 'me' ? -1 : right === 'me' ? 1 : left.localeCompare(right),
      )
      .map(([alias, memberId]) => {
        const cap = trusted.members.find(
          (member) => member.userId === memberId,
        )?.spendingCapVnd;

        return cap === null || cap === undefined
          ? alias
          : `${alias} (cap ${cap} VND)`;
      })
      .join(', ');

    const limit = spendingLimitLine(
      context.amountVnd,
      trusted.members.map((member) => member.spendingCapVnd),
    );
    const holiday = await this.holidayLine(trusted.dates);

    const execution = {
      stage: 'COLLECTION' as const,
      attempt,
      workerId,
      collection: true,
      // Only the alias key names are authoritative; never pass user ids to the
      // model (G: no names or emails to the model).
      activeAliases: [...aliasMap.keys()],
    };

    let loop: AgentLoop;

    try {
      // Fail-closed: ledger open and stage policy composition must succeed
      // before any model or tool work. No legacy fallback exists.
      loop = await this.deps.loopFor(
        trusted.groupId,
        {
          runId,
          requestId,
          userId: trusted.userId,
          groupId: trusted.groupId,
        },
        execution,
      );
    } catch (error) {
      if (this.deps.telemetry) {
        emitExecutionOutcome({
          telemetry: this.deps.telemetry,
          runId,
          requestId,
          errorCode: 'LEDGER_REJECTED',
        });
      }
      this.logger.warn(
        `run ${runId} status=failed limit=LEDGER_REJECTED stage=COLLECTION reason=${error instanceof Error ? error.name : 'LedgerInitializationError'}`,
      );

      throw new ProblemDetailsException({
        status: 503,
        type: 'durable-ledger-unavailable',
        code: 'DURABLE_LEDGER_UNAVAILABLE',
        title: 'Service Unavailable',
        detail:
          'The durable execution budget could not be initialized. No model or tool work was started.',
      });
    }

    const result = await loop.run(
      [
        `Plan ${trusted.date}: ${input.prompt}`,
        `Each day is available from ${trusted.hoursFrom} to ${trusted.hoursTo} (Vietnam time).`,
        `Each day starts at ${trusted.startingPoint} at ${trusted.hoursFrom}.`,
        `Participants: ${aliases}. Use these aliases in "for" and "memberIds".`,
        ...(limit === null ? [] : [limit]),
        ...(holiday === null ? [] : [holiday]),
        'Every member must choose at least one menu item at every stop, or the plan shows no spending for them.',
      ].join('\n'),
      context,
    );

    // A run that produced nothing usable is a failure, not an empty success.
    // Fail closed for any failed + null-draft result (provider failure, repair
    // exhaustion, timeout, ledger refusal), never only for a warning prefix.
    const noUsableDraft = PlanningRunService.hasNoUsableDraft(result);

    if (noUsableDraft) {
      // The cached replay preserves the same 502 problem details without
      // leaking provider messages, validator diagnostics, or stack traces,
      // and no draft is ever fabricated.
      const problem = PlanningRunService.failureProblem();

      this.logOutcome(runId, result, trusted);

      if (
        idempotency !== undefined &&
        key !== undefined &&
        scope !== undefined
      ) {
        await this.confirmDurableCompletion(idempotency, scope, {
          workerId,
          responseStatus: 502,
          responseBody: {
            type: problem.type,
            title: problem.title,
            status: problem.status,
            detail: problem.detail,
            code: problem.code,
          },
          runId,
        });
      }

      throw problem;
    }

    const view: PlanningRunView = {
      runId,
      // A no-draft result never leaves this method as a successful 201 view;
      // the fail-closed branch above handles failed + null draft, and any
      // remaining null-draft shape is explicitly reported as failed.
      status: result.draft === null ? 'failed' : result.status,
      draft:
        result.draft === null
          ? null
          : jsonSafeDraft(resolveDraftMembers(result.draft, aliasMap)),
      warnings: result.warnings,
      limitReached: result.limitReached,
      toolCalls: result.toolCalls.length,
      repairRounds: result.repairRounds,
      // Only a zero-violation business validation may be reported as validated.
      validated: result.status === 'completed',
    };
    if (idempotency !== undefined && key !== undefined && scope !== undefined) {
      const replay = await this.confirmDurableCompletion(idempotency, scope, {
        workerId,
        responseStatus: 200,
        responseBody: view,
        runId,
      });
      if (replay !== null) {
        return replay;
      }
    }

    return view;
  }

  /**
   * The holiday notice for this request, or `null`.
   *
   * Reference data is read from the same loader the tools use, so the notice
   * and `get_weather` can never disagree about a date. A loader that is absent
   * or throws is no notice at all: a holiday hint is never a reason to fail a
   * run that would otherwise succeed.
   */
  private async holidayLine(dates: readonly string[]): Promise<string | null> {
    if (this.deps.referenceData === undefined) {
      return null;
    }

    try {
      const { weather } = await this.deps.referenceData();

      return holidayContextLine(weather, dates);
    } catch {
      return null;
    }
  }

  /**
   * One diagnostic line per run, at the level its outcome deserves.
   *
   * It answers the question the run log cannot ("why did the agent fail?"):
   * the outcome, the limit that stopped it, the model's own warning strings
   * and a per-tool tally of failures. The warnings are produced by this
   * backend (a limit name, a provider error class, a rule or schema message),
   * never a raw model answer, and the prompt, the draft and the tool results
   * are never logged.
   */
  private logOutcome(
    runId: string,
    result: Awaited<ReturnType<AgentLoop['run']>>,
    trusted: TrustedPlanningContext,
  ): void {
    const failedCalls = result.toolCalls
      .filter((call) => !call.ok)
      .reduce<Record<string, number>>((tally, call) => {
        tally[call.name] = (tally[call.name] ?? 0) + 1;

        return tally;
      }, {});

    const line = [
      `run ${runId}`,
      `status=${result.status}`,
      `limit=${result.limitReached ?? 'none'}`,
      `toolCalls=${result.toolCalls.length}`,
      `failedToolCalls=${JSON.stringify(failedCalls)}`,
      `repairRounds=${result.repairRounds}`,
      `draft=${result.draft === null ? 'none' : 'present'}`,
      `groupId=${trusted.groupId ?? 'none'}`,
      `warnings=${JSON.stringify(result.warnings)}`,
    ].join(' ');

    if (result.status === 'completed') {
      this.logger.log(line);

      return;
    }

    this.logger.warn(line);
  }
}
