import { randomUUID } from 'node:crypto';

import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import type { ToolContext } from '../tools/tool.js';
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
  readonly loopFor: (
    groupId: string | null,
    identity?: {
      readonly runId: string;
      readonly requestId: string;
      readonly userId: string;
      readonly groupId: string | null;
    },
  ) => AgentLoop;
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

export class PlanningRunService {
  private readonly contextBuilder: TrustedRequestContextBuilder;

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
        ].join('\n'),
        context,
      );

    // A run that produced nothing usable is a failure, not an empty success.
    if (result.status === 'failed' && result.draft === null) {
      throw new ProblemDetailsException({
        status: 502,
        type: 'agent-run-failed',
        code: 'AGENT_RUN_FAILED',
        title: 'Bad Gateway',
        detail:
          'The agent could not produce a usable plan. Check the deployment configuration and try again.',
      });
    }

    return {
      runId,
      status: result.status,
      draft: result.draft,
      warnings: result.warnings,
      limitReached: result.limitReached,
      toolCalls: result.toolCalls.length,
      repairRounds: result.repairRounds,
      // Only a zero-violation business validation may be reported as validated.
      validated: result.status === 'completed',
    };
  }
}
