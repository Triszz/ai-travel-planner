import { Inject, Injectable } from '@nestjs/common';

import {
  COLLECTION_MAX_CANDIDATES,
  COLLECTION_MIN_CANDIDATES,
  type ValidatedCollectionResponse,
} from '../agent/collection/collection-response.js';
import type { PlaceEvidence } from '../agent/collection/provenance.js';
import { toCandidateItems } from '../agent/collection/scoring.js';
import {
  AGENT_LOOP_FOR,
  AGENT_REFERENCE_DATA,
} from '../agent/http/agent.module.js';
import {
  parsePlanningRunBody,
  PlanningRunRequestError,
  type PlanningRunInput,
} from '../agent/http/planning-run.request.js';
import {
  PlanningRunService,
  type PlanningRunDependencies,
  type PlanningRunView,
} from '../agent/http/planning-run.service.js';
import type { AgentLimit } from '../agent/loop/agent-loop.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { CLOCK, type Clock } from '../common/clock.js';
import { GROUP_STORE, type GroupStore } from '../groups/group.store.js';
import { createTelemetryRecorder } from '../observability/recorder.js';
import type { TelemetrySink } from '../observability/sink.js';
import { TELEMETRY_SINK } from '../observability/telemetry.module.js';
import {
  PLANNING_RUN_REPOSITORY,
  type PlanningRunRepository,
} from '../planning-runs/planning-run.repository.js';
import { shortlistProblem } from './candidate-shortlist.problem.js';
import {
  resultOf,
  type ShortlistResult,
} from './candidate-shortlist.service.js';
import type { BudgetPersistenceRepository } from './repositories/budget-ledger.port.js';
import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from './repositories/repository.interfaces.js';
import {
  BUDGET_PERSISTENCE_REPOSITORY,
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
} from './repositories/repository.tokens.js';

interface CollectionOutput {
  readonly candidates: ValidatedCollectionResponse['candidates'];
  readonly provenance: ReadonlyMap<string, PlaceEvidence>;
}
function parseInput(body: unknown): PlanningRunInput {
  try {
    return parsePlanningRunBody(body);
  } catch (error) {
    if (error instanceof PlanningRunRequestError) {
      throw new ProblemDetailsException(error.problem);
    }
    throw error;
  }
}

/// Throws the shortlist contract's problem for a run that a collection limit
/// stopped. Returns for every other reason (provider, spend cap, ledger, lost
/// worker, unknown): those are not shortlist outcomes and stay a 502.
function rejectCollectionLimit(limit: AgentLimit): void {
  switch (limit) {
    case 'REPAIR_ROUNDS':
      return shortlistProblem(
        422,
        'SHORTLIST_INVALID',
        'The agent could not produce a valid shortlist for this request.',
      );
    case 'TOOL_CALLS':
    case 'TIMEOUT':
      return shortlistProblem(
        409,
        'SHORTLIST_COLLECTION_FAILED',
        'Collection stopped before a shortlist was ready. Start a new request.',
      );
    default:
      return;
  }
}

/// The validated output of a completed collection run.
function collectionOf(run: PlanningRunView): CollectionOutput {
  if (run.status !== 'completed') {
    shortlistProblem(
      502,
      'AGENT_RUN_FAILED',
      'The planning agent failed before it produced a shortlist.',
    );
  }

  const { candidates, provenance } = (run.draft ?? {}) as {
    candidates?: ValidatedCollectionResponse['candidates'];
    provenance?: Record<string, PlaceEvidence>;
  };
  // F4 returns provenance as a plain object keyed by place id (DQ-07).
  const evidence = new Map(Object.entries(provenance ?? {}));
  if (
    !Array.isArray(candidates) ||
    candidates.length < COLLECTION_MIN_CANDIDATES ||
    candidates.length > COLLECTION_MAX_CANDIDATES ||
    !candidates.every(({ placeId }) => evidence.has(placeId))
  ) {
    shortlistProblem(
      422,
      'SHORTLIST_INVALID',
      `A shortlist must contain ${COLLECTION_MIN_CANDIDATES} to ${COLLECTION_MAX_CANDIDATES} grounded candidates.`,
    );
  }
  return { candidates, provenance: evidence };
}
/// Stage 1: runs F4 collection, then stores its validated result as `READY`.
///
/// The agent runs outside any transaction. Nothing is stored for a run that
/// did not complete, and the shortlist and its items commit together.
@Injectable()
export class ShortlistCollectionService {
  constructor(
    @Inject(GROUP_STORE)
    private readonly groups: GroupStore,
    @Inject(PLANNING_RUN_REPOSITORY)
    private readonly runs: PlanningRunRepository,
    @Inject(AGENT_LOOP_FOR)
    private readonly loopFor: PlanningRunDependencies['loopFor'],
    @Inject(AGENT_REFERENCE_DATA)
    private readonly referenceData: PlanningRunDependencies['referenceData'],
    @Inject(TELEMETRY_SINK)
    private readonly telemetry: TelemetrySink,
    @Inject(CANDIDATE_SHORTLIST_REPOSITORY)
    private readonly shortlists: CandidateShortlistRepository,
    @Inject(CANDIDATE_ITEM_REPOSITORY)
    private readonly items: CandidateItemRepository,
    @Inject(BUDGET_PERSISTENCE_REPOSITORY)
    private readonly budget: BudgetPersistenceRepository,
    @Inject(CLOCK)
    private readonly clock: Clock,
  ) {}

  async create(userId: string, body: unknown): Promise<ShortlistResult> {
    const input = parseInput(body);
    // The budget rules cannot judge an individual plan without an amount, so
    // its schedule could never be completed. Say so before any model call.
    if (input.groupId === null && input.amountVnd === null) {
      shortlistProblem(
        400,
        'INVALID_AMOUNT',
        'amountVnd is required when no group is selected.',
      );
    }
    const run = await this.collect(userId, input);
    const { candidates, provenance } = collectionOf(run);

    const { etag, body: view } = await this.shortlists.inTransaction(
      async (client) => {
        const shortlist = await this.shortlists.create(
          {
            runId: run.runId,
            ownerId: userId,
            groupId: input.groupId,
            status: 'READY',
            stage: 'COLLECTION',
            planningInput: {
              prompt: input.prompt,
              date: input.date,
              hoursFrom: input.hoursFrom,
              hoursTo: input.hoursTo,
              startingPoint: input.startingPoint,
              amountVnd: input.amountVnd,
            },
          },
          client,
        );
        const items = await this.items.createMany(
          toCandidateItems({
            shortlistId: shortlist.id,
            candidates,
            provenanceByPlace: provenance,
          }),
          client,
        );
        return resultOf({
          shortlist,
          items: items.sort((left, right) => left.ordinal - right.ordinal),
        });
      },
    );

    const account = (await this.budget.snapshot(run.runId))?.account;
    return {
      etag,
      body: {
        ...(view as Record<string, unknown>),
        budget: {
          toolCallsUsed: account?.toolCallsUsed ?? run.toolCalls,
          executionMsUsed: account?.activeMsUsed ?? null,
          repairRoundsUsed: account?.repairRoundsUsed ?? run.repairRounds,
        },
      },
    };
  }

  /// Runs F4 collection and keeps the reason its loop stopped.
  ///
  /// F4 answers every run without a draft with the same 502, which is right
  /// for its own endpoint but hides the 422 and 409 this one must report. The
  /// reason is read from the loop's typed result, never from a message.
  private async collect(
    userId: string,
    input: PlanningRunInput,
  ): Promise<PlanningRunView> {
    let limit: AgentLimit = null;
    const service = new PlanningRunService({
      groups: this.groups,
      runs: this.runs,
      budgetRepository: this.budget,
      referenceData: this.referenceData,
      clock: this.clock,
      telemetry: createTelemetryRecorder({ sink: this.telemetry }),
      loopFor: async (...args) => {
        const loop = await this.loopFor(...args);
        const run = loop.run.bind(loop);
        loop.run = async (...request) => {
          const result = await run(...request);
          limit = result.limitReached;
          return result;
        };
        return loop;
      },
    });

    try {
      const view = await service.run(userId, input);
      if (view.status !== 'completed') rejectCollectionLimit(limit);
      return view;
    } catch (error) {
      if (
        error instanceof ProblemDetailsException &&
        error.code === 'AGENT_RUN_FAILED'
      ) {
        rejectCollectionLimit(limit);
      }
      throw error;
    }
  }
}
