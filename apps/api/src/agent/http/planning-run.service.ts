import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';

import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { PlanningRunRepository } from '../../planning-runs/planning-run.repository.js';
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
}

export interface PlanningRunDependencies {
  readonly groups: GroupStore;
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
  ) => AgentLoop;
  /**
   * Records who started the run.
   *
   * A run id is returned to the client and kept on a problem report, so the
   * server must be able to answer "whose run is this?" later without trusting
   * the caller. This is that record.
   */
  readonly runs: PlanningRunRepository;
}

/**
 * The tool context of a run: only what the verified context can prove.
 *
 * `amountVnd` is set for an individual request with its own amount, and absent
 * otherwise. A group request carries no amount at all, so the group's persisted
 * total is the only budget the rules can see.
 */
export function toolContextOf(
  context: TrustedPlanningContext,
  requestId: string,
): ToolContext {
  return {
    userId: context.userId,
    groupId: context.groupId,
    requestId,
    dates: [...context.dates],
    hours: { from: context.hoursFrom, to: context.hoursTo },
    startingPoint: context.startingPoint,
    asOf: context.date,
    ...(context.amountVnd === null ? {} : { amountVnd: context.amountVnd }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export class PlanningRunService {
  private readonly contextBuilder: TrustedRequestContextBuilder;
  private readonly logger = new Logger(PlanningRunService.name);

  constructor(private readonly deps: PlanningRunDependencies) {
    this.contextBuilder = new TrustedRequestContextBuilder(deps.groups);
  }

  async run(userId: string, input: PlanningRunInput): Promise<PlanningRunView> {
    // The one place that decides the run's group: membership is read from the
    // store, and the caller's identity from the session, never from the body.
    const trusted = await this.contextBuilder.build(userId, input);

    const runId = randomUUID();
    const requestId = runId;
    const context = toolContextOf(trusted, requestId);

    // Recorded before the loop runs, so a run that is reported later can be
    // proved to belong to this member. A failure to record is not ignored:
    // a run whose owner is unknown could not be read back safely.
    await this.deps.runs.record({
      runId,
      ownerId: trusted.userId,
      groupId: trusted.groupId,
      createdAt: new Date(),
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

    const result = await this.deps
      .loopFor(trusted.groupId, {
        runId,
        requestId,
        userId: trusted.userId,
        groupId: trusted.groupId,
      })
      .run(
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
    if (result.status === 'failed' && result.draft === null) {
      this.logOutcome(runId, result, trusted);

      throw new ProblemDetailsException({
        status: 502,
        type: 'agent-run-failed',
        code: 'AGENT_RUN_FAILED',
        title: 'Bad Gateway',
        detail:
          'The agent could not produce a usable plan. Check the deployment configuration and try again.',
      });
    }

    this.logOutcome(runId, result, trusted);

    // The model named people by alias; what is stored and costed is user ids.
    const draft =
      result.draft === null
        ? null
        : resolveDraftMembers(result.draft, aliasMap);

    return {
      runId,
      status: result.status,
      draft,
      warnings: result.warnings,
      limitReached: result.limitReached,
      toolCalls: result.toolCalls.length,
      repairRounds: result.repairRounds,
      // Only a zero-violation business validation may be reported as validated.
      validated: result.status === 'completed',
    };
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
