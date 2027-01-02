import { createHash, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { holidayContextLine } from '../agent/domain/holiday-context.js';
import {
  buildParticipantAliases,
  type ParticipantAliases,
} from '../agent/domain/member-aliases.js';
import { spendingLimitLine } from '../agent/domain/spending-limit.js';
import {
  AGENT_LOOP_FOR,
  AGENT_REFERENCE_DATA,
} from '../agent/http/agent.module.js';
import {
  resolveDraftMembers,
  toolContextOf,
  type PlanningRunDependencies,
} from '../agent/http/planning-run.service.js';
import type { AgentReferenceData } from '../agent/http/reference-data.js';
import {
  TrustedRequestContextBuilder,
  type TrustedPlanningContext,
} from '../agent/http/trusted-request-context.js';
import type { AgentLoop } from '../agent/loop/agent-loop.js';
import { CLOCK, type Clock } from '../common/clock.js';
import { GROUP_STORE, type GroupStore } from '../groups/group.store.js';
import type { PlaceRepository } from '../places/repositories/place.repository.js';
import { PLACE_REPOSITORY } from '../places/repositories/repository.tokens.js';
import { vietnamDateOf } from '../plans/domain/schedule-rules.js';
import { parseSchedule, type Schedule } from '../plans/domain/schedule.js';
import {
  PlanDraftService,
  type PlanDraftView,
} from '../plans/plan-draft.service.js';
import {
  outOfRangeWarnings,
  type WeatherWarning,
} from '../weather/forecast.js';
import {
  WEATHER_PROVIDER,
  type WeatherProvider,
} from '../weather/weather-provider.js';
import { shortlistProblem } from './candidate-shortlist.problem.js';
import {
  assertRunId,
  CandidateShortlistService,
  inProgress,
  parseBody,
  parseIdempotencyKey,
  type Header,
} from './candidate-shortlist.service.js';
import {
  IdempotencyFingerprintConflictError,
  WorkerFenceError,
  type CandidateItemRecord,
  type CandidateShortlistRecord,
  type ShortlistPlanningInput,
} from './persistence.types.js';
import type { BudgetPersistenceRepository } from './repositories/budget-ledger.port.js';
import type { IdempotencyRepository } from './repositories/idempotency.port.js';
import { idempotencyScope } from './repositories/prisma/prisma-mappers.js';
import type { CandidateShortlistRepository } from './repositories/repository.interfaces.js';
import {
  BUDGET_PERSISTENCE_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from './repositories/repository.tokens.js';

const SCHEDULE_ENDPOINT = 'POST /api/v1/planning-runs/:runId/schedule';
const IDEMPOTENCY_TTL_MS = 86_400_000;
/// Longer than the 90 s shared execution budget, so a live run never loses its
/// claim; a crashed one can be retried once it passes.
const SCHEDULE_LEASE_MS = 120_000;

export interface ScheduleResult {
  readonly replayed: boolean;
  readonly body: PlanDraftView & {
    readonly budget: unknown;
    /// Trip dates whose rain could not be checked when this was generated.
    readonly warnings: readonly WeatherWarning[];
  };
}

interface Generated {
  readonly planId: string;
  readonly warnings: readonly WeatherWarning[];
}

interface Attempt {
  readonly shortlist: CandidateShortlistRecord;
  readonly input: ShortlistPlanningInput;
  /// The Vietnam date this attempt runs on: day 1 of the 7-day forecast.
  readonly asOf: string;
  readonly placeIds: readonly string[];
  readonly scope: string;
  readonly workerId: string;
}

/// The stored request, or a refusal when it can never produce a valid plan.
function schedulableInput(
  shortlist: CandidateShortlistRecord,
  asOf: string,
): ShortlistPlanningInput {
  const input = shortlist.planningInput ?? null;
  if (
    input === null ||
    (shortlist.groupId === null && input.amountVnd === null)
  ) {
    shortlistProblem(
      409,
      'SHORTLIST_STATE_CONFLICT',
      'This shortlist does not carry the trip details a schedule needs. Start a new request.',
    );
  }
  // A date before `asOf` is outside the forecast, so the rain rule would skip
  // it. The evaluator refuses such a request too.
  if (input.date < asOf) {
    shortlistProblem(
      409,
      'SHORTLIST_STATE_CONFLICT',
      'The trip date of this shortlist has passed. Start a new request.',
    );
  }
  return input;
}

function warningsOf({ asOf, input }: Attempt): WeatherWarning[] {
  return outOfRangeWarnings(asOf, [input.date]);
}

function assertStartable(shortlist: CandidateShortlistRecord): void {
  switch (shortlist.status) {
    case 'CONFIRMED':
      return;
    case 'SCHEDULE_GENERATED':
      return shortlistProblem(
        409,
        'SCHEDULE_ALREADY_GENERATED',
        'A schedule has already been generated for this shortlist.',
      );
    case 'SCHEDULE_GENERATING':
      return inProgress();
    case 'SCHEDULE_FAILED':
      return shortlistProblem(
        409,
        'SCHEDULE_GENERATION_FAILED',
        'Schedule generation failed. Retry with the original Idempotency-Key.',
      );
    default:
      return shortlistProblem(
        409,
        'SHORTLIST_NOT_CONFIRMED',
        'The candidate shortlist must be confirmed before a schedule can be created.',
      );
  }
}

/// Stage 2: turns a confirmed shortlist into one private plan draft.
///
/// The attempt is claimed in a short transaction, the agent runs outside any
/// transaction, and the plan, `SCHEDULE_GENERATED` and the completed key then
/// commit together. A failed attempt never leaves a plan behind.
@Injectable()
export class ShortlistScheduleService {
  private readonly logger = new Logger(ShortlistScheduleService.name);

  constructor(
    private readonly access: CandidateShortlistService,
    private readonly drafts: PlanDraftService,
    @Inject(CANDIDATE_SHORTLIST_REPOSITORY)
    private readonly shortlists: CandidateShortlistRepository,
    @Inject(IDEMPOTENCY_REPOSITORY)
    private readonly idempotency: IdempotencyRepository,
    @Inject(BUDGET_PERSISTENCE_REPOSITORY)
    private readonly budget: BudgetPersistenceRepository,
    @Inject(GROUP_STORE)
    private readonly groups: GroupStore,
    @Inject(PLACE_REPOSITORY)
    private readonly places: PlaceRepository,
    @Inject(AGENT_LOOP_FOR)
    private readonly loopFor: PlanningRunDependencies['loopFor'],
    @Inject(AGENT_REFERENCE_DATA)
    private readonly referenceData: () => Promise<AgentReferenceData>,
    @Inject(CLOCK)
    private readonly clock: Clock,
    @Inject(WEATHER_PROVIDER)
    private readonly weather: WeatherProvider,
  ) {}

  async get(userId: string, runId: string): Promise<PlanDraftView> {
    assertRunId(runId);
    await this.access.authorize(userId, runId);
    const planId = (await this.shortlists.findByRunId(runId))?.schedulePlanId;
    if (planId === undefined || planId === null) {
      shortlistProblem(
        404,
        'SCHEDULE_NOT_GENERATED',
        'No schedule has been generated for this shortlist.',
      );
    }
    return this.drafts.get(userId, planId);
  }

  async generate(
    userId: string,
    runId: string,
    keyHeader: Header,
    rawBody: unknown,
  ): Promise<ScheduleResult> {
    assertRunId(runId);
    const key = parseIdempotencyKey(keyHeader);
    parseBody(rawBody, []);
    await this.access.authorize(userId, runId);

    const started = await this.begin(userId, runId, key);
    if ('planId' in started) {
      return this.resultOf(
        runId,
        await this.drafts.get(userId, started.planId),
        started.warnings,
        true,
      );
    }

    let view: PlanDraftView;
    try {
      const schedule = await this.runAgent(userId, started);
      view = await this.createPlan(userId, started, schedule);
    } catch (error) {
      await this.fail(started);
      if (error instanceof WorkerFenceError) {
        this.logger.warn(
          `schedule ${runId} attempt=${started.shortlist.attempt} lost its claim: ${error.message}`,
        );
        return this.generationFailed(runId);
      }
      throw error;
    }
    return this.resultOf(runId, view, warningsOf(started), false);
  }

  /// Claims the next attempt, or returns the result of a completed key.
  private async begin(
    userId: string,
    runId: string,
    key: string,
  ): Promise<Attempt | Generated> {
    const scope = idempotencyScope(userId, SCHEDULE_ENDPOINT, key);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([SCHEDULE_ENDPOINT, runId.toLowerCase()]))
      .digest('hex');
    const workerId = randomUUID();
    const asOf = vietnamDateOf(this.clock.now().toISOString())!;

    try {
      return await this.shortlists.inTransaction(async (client) => {
        const { shortlist, items } = await this.access.lock(client, runId);
        const now = Date.now();
        const leaseExpiresAt = new Date(now + SCHEDULE_LEASE_MS);
        let input: ShortlistPlanningInput;

        if ((await this.idempotency.lockByScope(client, scope)) !== null) {
          const existing = await this.idempotency.assertFingerprint(
            scope,
            fingerprint,
            client,
          );
          if (existing.status === 'completed') {
            const stored = existing.responseBody as Partial<Generated> | null;
            return {
              planId: existing.resultRef!,
              warnings: stored?.warnings ?? [],
            };
          }
          input = schedulableInput(shortlist, asOf);
          // Succeeds after a recorded failure or an expired (crashed) lease.
          const reclaimed = await this.idempotency.reclaimExpiredLease(
            scope,
            leaseExpiresAt,
            workerId,
            client,
          );
          if (reclaimed === null) inProgress();
        } else {
          assertStartable(shortlist);
          input = schedulableInput(shortlist, asOf);
          const claimed = await this.idempotency.claim(
            {
              ownerId: userId,
              endpoint: SCHEDULE_ENDPOINT,
              idempotencyKey: key,
              runId: shortlist.runId,
              fingerprint,
              workerId,
              leaseExpiresAt,
              expiresAt: new Date(now + IDEMPOTENCY_TTL_MS),
            },
            client,
          );
          if (claimed.workerId !== workerId) inProgress();
        }

        return {
          shortlist: await this.shortlists.updateState(
            {
              runId: shortlist.runId,
              expectedVersion: shortlist.version,
              status: 'SCHEDULE_GENERATING',
              stage: 'SCHEDULE',
              attempt: shortlist.attempt + 1,
            },
            client,
          ),
          input,
          asOf,
          placeIds: items
            .filter((item: CandidateItemRecord) => item.selection)
            .map((item) => item.placeId),
          scope,
          workerId,
        };
      });
    } catch (error) {
      if (error instanceof IdempotencyFingerprintConflictError) {
        shortlistProblem(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was already used for a different request.',
        );
      }
      throw error;
    }
  }

  private async runAgent(userId: string, attempt: Attempt): Promise<Schedule> {
    const { shortlist, input, placeIds, workerId } = attempt;
    const { runId, groupId } = shortlist;
    await this.assertForecast(attempt);
    const trusted = await new TrustedRequestContextBuilder(this.groups).build(
      userId,
      { ...input, groupId },
    );
    const aliases = buildParticipantAliases(
      userId,
      trusted.members.map((member) => ({
        userId: member.userId,
        status: 'active' as const,
      })),
    );
    const prompt = await this.promptFor(trusted, input, placeIds, aliases);

    let loop: AgentLoop;
    try {
      loop = await this.loopFor(
        groupId,
        { runId, requestId: runId, userId, groupId },
        {
          stage: 'SCHEDULE',
          attempt: shortlist.attempt,
          workerId,
          collection: false,
        },
      );
    } catch {
      shortlistProblem(
        503,
        'DURABLE_LEDGER_UNAVAILABLE',
        'The durable execution budget could not be initialized. No model or tool work was started.',
      );
    }

    const result = await loop.run(
      prompt,
      toolContextOf(trusted, runId, attempt.asOf),
    );
    if (result.status !== 'completed' || result.draft === null) {
      this.logger.warn(
        `schedule ${runId} attempt=${shortlist.attempt} status=${result.status} limit=${result.limitReached ?? 'none'} warnings=${JSON.stringify(result.warnings)}`,
      );
      if (result.status === 'failed' && result.limitReached === null) {
        shortlistProblem(
          502,
          'AGENT_RUN_FAILED',
          'The planning agent failed before it produced a schedule.',
        );
      }
      return this.generationFailed(runId);
    }

    const schedule = parseSchedule(resolveDraftMembers(result.draft, aliases));
    // The agent's own rules do not know the shortlist, so the server decides.
    const outside = schedule.days
      .flatMap((day) => day.stops)
      .filter((stop) => !placeIds.includes(stop.placeId));
    if (outside.length > 0) {
      this.logger.warn(
        `schedule ${runId} attempt=${shortlist.attempt} used ${outside.length} stop(s) outside the confirmed shortlist`,
      );
      return this.generationFailed(runId);
    }
    return schedule;
  }

  /// Checked before the model runs, so a weather outage spends no budget.
  private async assertForecast({
    shortlist,
    input,
    asOf,
  }: Attempt): Promise<void> {
    const { outcome } = await this.weather.day({ asOf, date: input.date });
    if (outcome === 'PROVIDER_ERROR') {
      shortlistProblem(
        503,
        'WEATHER_PROVIDER_UNAVAILABLE',
        'The weather forecast is temporarily unavailable. Retry with the same Idempotency-Key.',
      );
    }
    if (outcome === 'DATA_MISSING') {
      this.logger.warn(
        `schedule ${shortlist.runId} attempt=${shortlist.attempt} has no forecast for ${input.date}`,
      );
      await this.generationFailed(shortlist.runId);
    }
  }

  private async promptFor(
    trusted: TrustedPlanningContext,
    input: ShortlistPlanningInput,
    placeIds: readonly string[],
    aliases: ParticipantAliases,
  ): Promise<string> {
    const caps = new Map(
      trusted.members.map((member) => [member.userId, member.spendingCapVnd]),
    );
    const participants = [...aliases]
      .sort(([left], [right]) =>
        left === 'me' ? -1 : right === 'me' ? 1 : left.localeCompare(right),
      )
      .map(([alias, memberId]) => {
        const cap = caps.get(memberId) ?? null;
        return cap === null ? alias : `${alias} (cap ${cap} VND)`;
      })
      .join(', ');
    // Menus are given up front: the tool budget is shared with collection, so
    // one get_menu call per candidate could use up what is left of it.
    const places = await Promise.all(
      placeIds.map(async (placeId) => {
        const place = await this.places.findById(placeId);
        if (place === null) return `- ${placeId}`;
        const menu = place.menuItems
          .map((item) => `${item.itemId} (${item.priceVnd} VND)`)
          .join(', ');
        return `- ${placeId}: ${place.name}, ${place.category}, about ${place.typicalDurationMin} minutes. Item ids: ${menu || 'none'}`;
      }),
    );
    const limit = spendingLimitLine(
      trusted.amountVnd ?? undefined,
      trusted.members.map((member) => member.spendingCapVnd),
    );
    const { weather } = await this.referenceData();
    const holiday = holidayContextLine(weather, trusted.dates);

    return [
      `Plan ${trusted.date}: ${input.prompt}`,
      `Each day is available from ${trusted.hoursFrom} to ${trusted.hoursTo} (Vietnam time).`,
      `Each day starts at ${trusted.startingPoint} at ${trusted.hoursFrom}.`,
      `Participants: ${participants}. Use these aliases in "for" and "memberIds".`,
      ...(limit === null ? [] : [limit]),
      ...(holiday === null ? [] : [holiday]),
      'Every member must choose at least one menu item at every stop, or the plan shows no spending for them.',
      'The user confirmed the places below. Every stop must be one of them; a plan with any other place is rejected. You do not have to use them all.',
      ...places,
    ].join('\n');
  }

  private createPlan(
    userId: string,
    attempt: Attempt,
    schedule: Schedule,
  ): Promise<PlanDraftView> {
    const { shortlist, input, scope, workerId } = attempt;
    return this.drafts.create(
      userId,
      {
        schedule,
        groupId: shortlist.groupId,
        requestId: null,
        mode: null,
        shortlistRunId: shortlist.runId,
        trip: {
          date: input.date,
          hoursFrom: input.hoursFrom,
          hoursTo: input.hoursTo,
          startingPoint: input.startingPoint,
        },
      },
      {
        attempt: shortlist.attempt,
        commit: async (planId, client) => {
          await this.shortlists.updateState(
            {
              runId: shortlist.runId,
              expectedVersion: shortlist.version,
              status: 'SCHEDULE_GENERATED',
              schedulePlanId: planId,
            },
            client,
          );
          // A replay rebuilds the response from the plan this names.
          await this.idempotency.complete(
            {
              scope,
              workerId,
              responseStatus: 201,
              responseBody: {
                planId,
                warnings: warningsOf(attempt).map((warning) => ({
                  ...warning,
                })),
              },
              resultRef: planId,
            },
            client,
          );
        },
      },
    );
  }

  /// Records a failed attempt. Does nothing once the plan has committed or a
  /// newer attempt has taken over.
  private async fail({ shortlist, scope, workerId }: Attempt): Promise<void> {
    await this.shortlists.inTransaction(async (client) => {
      const current = await this.shortlists.lockByRunId(
        client,
        shortlist.runId,
      );
      if (
        current?.status !== 'SCHEDULE_GENERATING' ||
        current.attempt !== shortlist.attempt
      ) {
        return;
      }
      await this.shortlists.updateState(
        {
          runId: shortlist.runId,
          expectedVersion: current.version,
          status: 'SCHEDULE_FAILED',
        },
        client,
      );
      await this.idempotency.markRetryable(scope, workerId, client);
    });
  }

  private async generationFailed(runId: string): Promise<never> {
    const left = await this.budget.snapshot(runId);
    return shortlistProblem(
      409,
      'SCHEDULE_GENERATION_FAILED',
      left !== null && left.remainingActiveMs <= 0
        ? 'No valid schedule was produced and this request has no execution budget left. Start a new request.'
        : 'No valid schedule was produced. Retry with the same Idempotency-Key.',
    );
  }

  private async resultOf(
    runId: string,
    view: PlanDraftView,
    warnings: readonly WeatherWarning[],
    replayed: boolean,
  ): Promise<ScheduleResult> {
    const account = (await this.budget.snapshot(runId))?.account;
    return {
      replayed,
      body: {
        ...view,
        warnings,
        budget: {
          toolCallsUsed: account?.toolCallsUsed ?? null,
          executionMsUsed: account?.activeMsUsed ?? null,
          repairRoundsUsed: account?.repairRoundsUsed ?? null,
        },
      },
    };
  }
}
