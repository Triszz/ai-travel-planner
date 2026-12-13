import { randomUUID } from 'node:crypto';

import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import type { ToolContext } from '../tools/tool.js';
import type { PlanningRunInput } from './planning-run.request.js';

/**
 * One private planning run.
 *
 * The run is **synchronous and stateless**: the draft is returned to the caller
 * and stored nowhere, so it is visible only to the requesting user. There is no
 * run id to retrieve later, because no run is persisted (that is the Save phase).
 *
 * The group is decided here from the session and the store, never from the
 * request body: a body `groupId` must match a group the caller is an active
 * member of, or the run is refused.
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

export class PlanningRunService {
  constructor(private readonly deps: PlanningRunDependencies) {}

  async run(userId: string, input: PlanningRunInput): Promise<PlanningRunView> {
    // A requested group must exist and the caller must be an active member.
    // Otherwise another user's group data could leak through the tools.
    if (input.groupId !== null) {
      const group = await this.deps.groups.findById(input.groupId);

      const member = group?.members.find(
        (entry) => entry.userId === userId && entry.status === 'active',
      );

      if (!group || !member) {
        throw new ProblemDetailsException({
          status: 404,
          type: 'group-not-found',
          code: 'GROUP_NOT_FOUND',
          title: 'Not Found',
          detail: 'The requested group was not found.',
        });
      }
    }

    // D-5 (M3-R4 audit): the whole available request context is passed.
    //
    // `amountVnd`, `hours` and `startingPoint` are deliberately **absent**:
    // this phase's request model persists none of them (the `POST
    // /api/v1/planning-runs` body is `prompt`, `date`, `groupId`, and there is
    // no `PlanningRequest` table yet — open decision U1). Omitting them makes
    // the rules report `NO_DATA`, so the run is `incomplete`; the alternative,
    // which the audit found, was to invent a `Number.MAX_SAFE_INTEGER` budget
    // and a `00:00-26:00` window, under which an unlimited plan validated.
    //
    // When U1 lands, the loader fills these three fields from the stored
    // request; nothing else in the chain has to change.
    const runId = randomUUID();
    const requestId = runId;
    const context: ToolContext = {
      userId,
      groupId: input.groupId,
      requestId,
      dates: [input.date],
      asOf: input.date,
    };

    const result = await this.deps
      .loopFor(input.groupId, {
        runId,
        requestId,
        userId,
        groupId: input.groupId,
      })
      .run(`Plan ${input.date}: ${input.prompt}`, context);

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
