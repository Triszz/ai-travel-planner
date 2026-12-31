import { Inject, Injectable } from '@nestjs/common';

import {
  COLLECTION_MAX_CANDIDATES,
  COLLECTION_MIN_CANDIDATES,
  type ValidatedCollectionResponse,
} from '../agent/collection/collection-response.js';
import { toCandidateItems } from '../agent/collection/scoring.js';
import {
  parsePlanningRunBody,
  PlanningRunRequestError,
  type PlanningRunInput,
} from '../agent/http/planning-run.request.js';
import {
  PlanningRunService,
  type PlanningRunView,
} from '../agent/http/planning-run.service.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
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

type CollectionOutput = Pick<
  ValidatedCollectionResponse,
  'candidates' | 'provenance'
>;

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

/// The validated output of a completed collection run, or the contract's
/// problem for the way the run ended.
function collectionOf(run: PlanningRunView): CollectionOutput {
  if (run.status !== 'completed') {
    if (run.limitReached === null) {
      shortlistProblem(
        502,
        'AGENT_RUN_FAILED',
        'The planning agent failed before it produced a shortlist.',
      );
    }
    if (run.limitReached === 'REPAIR_ROUNDS') {
      shortlistProblem(
        422,
        'SHORTLIST_INVALID',
        'The agent could not produce a valid shortlist for this request.',
      );
    }
    shortlistProblem(
      409,
      'SHORTLIST_COLLECTION_FAILED',
      'Collection stopped before a shortlist was ready. Start a new request.',
    );
  }

  const { candidates, provenance } = (run.draft ??
    {}) as Partial<CollectionOutput>;
  if (
    !Array.isArray(candidates) ||
    !(provenance instanceof Map) ||
    candidates.length < COLLECTION_MIN_CANDIDATES ||
    candidates.length > COLLECTION_MAX_CANDIDATES
  ) {
    shortlistProblem(
      422,
      'SHORTLIST_INVALID',
      `A shortlist must contain ${COLLECTION_MIN_CANDIDATES} to ${COLLECTION_MAX_CANDIDATES} grounded candidates.`,
    );
  }
  return { candidates, provenance };
}

/// Stage 1: runs F4 collection, then stores its validated result as `READY`.
///
/// The agent runs outside any transaction. Nothing is stored for a run that
/// did not complete, and the shortlist and its items commit together.
@Injectable()
export class ShortlistCollectionService {
  constructor(
    private readonly runs: PlanningRunService,
    @Inject(CANDIDATE_SHORTLIST_REPOSITORY)
    private readonly shortlists: CandidateShortlistRepository,
    @Inject(CANDIDATE_ITEM_REPOSITORY)
    private readonly items: CandidateItemRepository,
    @Inject(BUDGET_PERSISTENCE_REPOSITORY)
    private readonly budget: BudgetPersistenceRepository,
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
    const run = await this.runs.run(userId, input);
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
}
