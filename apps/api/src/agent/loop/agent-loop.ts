import {
  parseSchedule,
  InvalidScheduleError,
} from '../../plans/domain/schedule.js';
import type { ToolContext, ToolResult } from '../tools/tool.js';
import type { DispatchObservation, ToolRegistry } from '../tools/registry.js';
import type { RunLogEntry } from './run-log.js';
import { buildRunLogEntry } from './run-log.js';
import { SEVEN_TOOL_NAMES } from '../tools/registry.js';
import { PLAN_RULE_NAMES } from '../domain/plan-rules.js';
import type { TelemetryRecorder } from '../../observability/recorder.js';
import {
  processSpendLedger,
  reserveForModelCall,
  type SpendLedger,
} from '../../observability/spend-cap.js';
import { costOfUsage } from '../../observability/pricing.js';
import type {
  TelemetryContext,
  TelemetryEventName,
} from '../../observability/event.js';
import type {
  ModelMessage,
  ModelProvider,
  ModelUsage,
  ToolDefinitionForModel,
} from '../port/model-provider.js';

/**
 * The agent loop.
 *
 * It owns the three hard limits of the contract, and it enforces them in code,
 * never through a prompt:
 *
 * - `repairRounds` (2): the initial generation is not a repair.
 * - `toolCalls` (12): every dispatch counts, including a failed one and one
 *   that never answers before the deadline.
 * - `timeoutMs` (90 s): wall clock, covering model calls and tool execution.
 *
 * The deadline is a real race, not a clock check around an await: when it
 * expires the run returns even if the model or a tool promise never resolves.
 * The clock is injected (`now`), so a test proves this without sleeping.
 *
 * Business validation is mandatory: a schema-valid draft is never reported as
 * completed unless the injected validator returned zero violations.
 */

export const AGENT_LIMITS = {
  repairRounds: 2,
  toolCalls: 12,
  timeoutMs: 90_000,
} as const;

export type AgentLimit =
  'REPAIR_ROUNDS' | 'TOOL_CALLS' | 'TIMEOUT' | 'SPEND_CAP' | null;

/**
 * When the loop tells the model how many calls it still has.
 *
 * At or below this many remaining calls, a run is one exploration away from
 * being cut off with no plan, so the model is asked to wrap up. It is a
 * message, never a change to the counting: the limit still applies exactly.
 */
const TOOL_BUDGET_NUDGE_AT = 2;

/**
 * How many violations one warning quotes.
 *
 * A validator can return a long list; the warning is a diagnostic, so it
 * stays readable and says how many it left out.
 */
const MAX_REPORTED_VIOLATIONS = 5;

export interface AgentRunResult {
  readonly status: 'completed' | 'incomplete' | 'failed';
  readonly draft: Record<string, unknown> | null;
  readonly warnings: readonly string[];
  readonly limitReached: AgentLimit;
  readonly toolCalls: readonly {
    readonly name: string;
    readonly ok: boolean;
  }[];
  readonly repairRounds: number;
  /**
   * What the run's model calls reported, summed over the run.
   *
   * Tokens are added only when the provider reported them, and the cost only
   * for calls the price table could price, so `unpricedCalls` says what the
   * cost total leaves out. It is per run and never crosses runs.
   */
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
    readonly costMicros: number;
    readonly pricedCalls: number;
    readonly unpricedCalls: number;
  };
}

export interface DraftValidator {
  /** Returns the business violations of a schema-valid draft. */
  validate(draft: unknown, context: ToolContext): Promise<string[]>;
}

/**
 * How one dispatched call ended.
 *
 * `ok`: the tool returned a successful result.
 * `error`: the tool returned a structured error (a bad argument, no data, ...).
 * `timeout`: the call was dispatched but did not answer before the deadline.
 */
export type ToolCallOutcome = 'ok' | 'error' | 'timeout';

/**
 * One dispatched tool call, as it happened.
 *
 * `arguments` is exactly what the model sent, before the registry parsed it:
 * a log built from this callback therefore records the call the model really
 * made, never a reconstruction from the final plan. `ok`/`code` are the
 * registry's own outcome, so a failed call can never be logged as a success.
 *
 * The observer is called exactly once per dispatched call, including a call
 * that never answers: that one is reported with `outcome: 'timeout'`, after
 * the deadline, never when it happens to settle later.
 */
export interface ObservedToolCall {
  /** 1-based position in this run, counting every dispatch. */
  readonly seq: number;
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly ok: boolean;
  /** The tool result's error code when `ok` is false, else null. */
  readonly code: string | null;
  /** Distinguishes a success, a tool error and a timeout. */
  readonly outcome: ToolCallOutcome;
}

export interface AgentLoopOptions {
  readonly model: ModelProvider;
  readonly registry: ToolRegistry;
  /** A monotonic clock in milliseconds. Injected so tests never sleep. */
  readonly now: () => number;
  /** Mandatory: the loop cannot claim success without a real validator. */
  readonly validateDraft: DraftValidator;
  /**
   * Optional privacy-safe run log sink. It receives a finished entry, never a
   * prompt, a model output or a tool result, so a log cannot leak user data.
   * A sink that throws never fails the run.
   */
  readonly onRunLogged?: (entry: RunLogEntry) => void;
  /**
   * Optional observer of every dispatched tool call, in order.
   *
   * It is called exactly once per dispatch, at the point the call happens,
   * with the model's raw arguments and the registry's outcome, so a caller can
   * record the real execution sequence instead of inferring it afterwards. A
   * call that times out is reported too, with `outcome: 'timeout'`, so the log
   * and the call count agree. A throwing observer never fails the run: the log
   * is evidence, never a reason.
   */
  readonly onToolCall?: (call: ObservedToolCall) => void;
  /**
   * Optional telemetry recorder.
   *
   * It receives structured spans for the run, each model call, each tool
   * call, each repair round and the final validator. It is never a reason for
   * a run to fail: the recorder itself contains every error, and a run's
   * outcome is decided before anything is recorded.
   */
  readonly telemetry?: TelemetryRecorder;
  /**
   * The spend ledger the run reserves against.
   *
   * It defaults to the process's one ledger, so a normal run shares the
   * deployment's cap. A test injects its own to prove a refusal without
   * touching the real budget.
   */
  readonly spendLedger?: SpendLedger;
  /** Identity written to the run log. Defaults keep a direct caller quiet. */
  readonly runLogIdentity?: {
    readonly runId: string;
    readonly requestId: string;
    readonly userId: string;
    readonly groupId: string | null;
  };
}

const SYSTEM_PROMPT = [
  'You plan day trips in Ho Chi Minh City.',
  'You may only read data by calling the provided tools.',
  'Never compute prices, caps or totals yourself: call compute_cost.',
  'Reply with a JSON plan: {"days":[{"date":"YYYY-MM-DD","stops":[{"placeId","startAt","endAt","selectedItems":[{"itemId","quantity","memberIds"}]}]}]}.',
  'startAt and endAt are full ISO 8601 datetimes with the +07:00 offset, e.g. 2026-12-14T14:00:00+07:00, never a bare HH:MM.',
  'That reply shape is only for your final answer. The stops you pass to compute_cost or validate_plan use their own documented shape (date/place/start/end/items), so follow each tool description rather than copying the plan JSON into a tool call.',
  `You have at most ${AGENT_LIMITS.toolCalls} tool calls for the whole trip, and the run is cut off at that number: spend them like a budget.`,
  'Never repeat a call with the same tool and the same arguments: the answer will be identical, so reuse what you already learned.',
  'When a tool returns an error, do not send the same call again: read the message, change the arguments, or move on.',
  'Call get_menu only for a place you are really going to use, and get_travel_time only for two places that are both in your plan.',
  'Call validate_plan at most twice, and only on a draft you are nearly ready to return.',
  'Once you have a workable plan, answer with the JSON plan immediately instead of exploring further.',
].join(' ');

function toolDefinitions(registry: ToolRegistry): ToolDefinitionForModel[] {
  return registry.metadata().map((tool) => ({
    name: tool.name,
    description: tool.description,
    argumentSchema: Object.fromEntries(
      Object.entries(tool.arguments).map(([key, rule]) => [
        key,
        rule === undefined
          ? {}
          : {
              kind: rule.kind,
              required: rule.required,
              ...('min' in rule && rule.min !== undefined
                ? { min: rule.min }
                : {}),
              ...('max' in rule && rule.max !== undefined
                ? { max: rule.max }
                : {}),
              ...('values' in rule && rule.values !== undefined
                ? { values: rule.values }
                : {}),
            },
      ]),
    ),
  }));
}

/** Reads the first JSON object out of a model message, ignoring code fences. */
function extractJson(content: string): unknown {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();

  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');

    if (start === -1 || end <= start) {
      return null;
    }

    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

/** The run is over: the in-flight promise is abandoned, never awaited again. */
const TIMED_OUT = Symbol('timed-out');

export class AgentLoop {
  private readonly model: ModelProvider;
  private readonly registry: ToolRegistry;
  private readonly now: () => number;
  private readonly validateDraft: DraftValidator;
  private readonly onRunLogged: ((entry: RunLogEntry) => void) | undefined;
  private readonly onToolCall: ((call: ObservedToolCall) => void) | undefined;
  private readonly telemetry: TelemetryRecorder | undefined;
  private readonly spendLedger: SpendLedger;
  private readonly runLogIdentity: NonNullable<
    AgentLoopOptions['runLogIdentity']
  >;

  constructor(options: AgentLoopOptions) {
    this.model = options.model;
    this.registry = options.registry;
    this.now = options.now;
    this.validateDraft = options.validateDraft;
    this.onRunLogged = options.onRunLogged;
    this.onToolCall = options.onToolCall;
    this.telemetry = options.telemetry;
    this.spendLedger = options.spendLedger ?? processSpendLedger();
    this.runLogIdentity = options.runLogIdentity ?? {
      runId: '',
      requestId: '',
      userId: '',
      groupId: null,
    };
  }

  /**
   * Races `work` against the deadline.
   *
   * The abandoned promise is already observed by the race, so a late
   * rejection cannot become an unhandled rejection. When the deadline wins,
   * the run's controller is aborted so the abandoned work is asked to stop
   * instead of continuing in the background.
   */
  private async withinDeadline<T>(
    work: Promise<T>,
    deadline: number,
    controller: AbortController,
  ): Promise<T | typeof TIMED_OUT> {
    const remaining = deadline - this.now();

    if (remaining <= 0) {
      work.catch(() => undefined);
      controller.abort();

      return TIMED_OUT;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), remaining);
      });

      const raced = await Promise.race([work, timeout]);

      if (raced === TIMED_OUT) {
        controller.abort();
      }

      return raced;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Reports one dispatched call to the observer, exactly once.
   *
   * A throwing observer never fails the run: the log is evidence, never a
   * reason. The call object is frozen, so an observer that keeps a reference
   * cannot see it change after the fact.
   */
  private observe(call: ObservedToolCall): void {
    try {
      this.onToolCall?.(Object.freeze({ ...call }));
    } catch {
      // The log is evidence, never a reason for a run to fail.
    }
  }

  /**
   * The one terminal event of a run, decided by the run's own outcome.
   *
   * `status` alone is not enough: a run stopped by a limit is `failed` or
   * `incomplete`, and the limit is what explains it. The mapping is therefore
   * limit first, then status.
   */
  private recordTerminal(result: AgentRunResult, durationMs: number): void {
    if (!this.telemetry) {
      return;
    }

    const base = { durationMs };

    if (result.limitReached === 'TIMEOUT') {
      this.emitSpan('run.timed_out', base);

      return;
    }

    if (result.limitReached !== null) {
      this.emitSpan('run.stopped_by_limit', {
        ...base,
        attributes: { limit: result.limitReached },
      });

      return;
    }

    if (result.status === 'completed') {
      this.emitSpan('run.completed', base);

      return;
    }

    if (result.status === 'incomplete') {
      this.emitSpan('run.incomplete', base);

      return;
    }

    this.emitSpan('run.failed', base);
  }

  /**
   * The rule codes of a list of violation messages, as a bounded code list.
   *
   * A message starts with its rule (`CLOSED at stop 1: ...`), and the hint
   * lines the validator appends start with prose. Only a leading token that is
   * a known rule code is kept, so a hint can never be read as a rule.
   */
  private static ruleCodesOf(violations: readonly string[]): string {
    // The plan rules, plus the two codes the loop itself can produce when it
    // cannot run the validator at all (`NO_DATA` from the validator's context,
    // `VALIDATOR` when it threw).
    const known = new Set<string>([...PLAN_RULE_NAMES, 'NO_DATA', 'VALIDATOR']);
    const codes = new Set<string>();

    for (const violation of violations) {
      const token = violation.split(/[\s:]/u)[0] ?? '';

      if (known.has(token)) {
        codes.add(token);
      }
    }

    return [...codes].sort().join(',');
  }

  /**
   * Emits one event with this run's identity attached.
   *
   * Every span of a run carries the same `runId`/`requestId`, taken from the
   * identity the run was created with, so no span invents its own id.
   */
  private emitSpan(
    eventName: TelemetryEventName,
    context: TelemetryContext = {},
  ): void {
    const { runId, requestId } = this.runLogIdentity;

    this.telemetry?.emit(eventName, {
      ...(runId === '' ? {} : { runId }),
      ...(requestId === '' ? {} : { requestId }),
      ...context,
    });
  }

  /**
   * A tool name that is safe to record: one of the seven, or `UNKNOWN_TOOL`.
   *
   * The model can name any string; the telemetry must not echo it. The run
   * log already applies the same rule.
   */
  private knownToolName(name: string): string {
    return (SEVEN_TOOL_NAMES as readonly string[]).includes(name)
      ? name
      : 'UNKNOWN_TOOL';
  }

  /**
   * The prompt size of one call, in tokens, before it is made.
   *
   * The provider reports the real count only afterwards, so a reservation has
   * to guess from what is being sent: roughly four characters per token for
   * the messages and the tool definitions, which is the usual English ratio.
   * A guess that is too low is corrected at settle time, because the actual
   * cost is counted in full.
   */
  private estimatePromptTokens(
    messages: readonly ModelMessage[],
    tools: readonly ToolDefinitionForModel[],
  ): number {
    const text =
      messages.reduce((total, message) => total + message.content.length, 0) +
      tools.reduce((total, tool) => total + JSON.stringify(tool).length, 0);

    return Math.ceil(text / 4);
  }

  /**
   * The run's cost, priced once from its summed tokens.
   *
   * It is never the sum of the per-call costs: each call is rounded to a whole
   * micro-USD, and adding rounded values drifts from the price of the sum (9
   * calls of 0.5 micro each: 9 vs 5). The CLI, the trace and the dashboard all
   * price the same totals, so they must report the same figure.
   */
  private runCostMicros(usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly pricedCalls: number;
  }): number {
    if (usage.pricedCalls === 0) {
      return 0;
    }

    const cost = costOfUsage(this.model.id, {
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    });

    return cost.available ? cost.micros : 0;
  }

  /**
   * Ends one reservation with what the call actually cost.
   *
   * A call whose usage was not reported is settled as unknown rather than as
   * zero: the tokens were spent either way, and a silent zero would make the
   * cap under-count every call the provider does not describe.
   */
  private settleModelCall(
    reservationId: string,
    usage: ModelUsage | undefined,
    totals?: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      pricedCalls: number;
      unpricedCalls: number;
    },
  ): void {
    const cost =
      usage === undefined
        ? null
        : costOfUsage(this.model.id, {
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
          });

    if (totals !== undefined) {
      // Only what was reported is added: an omitted count stays unknown, and
      // is never folded in as a zero.
      totals.promptTokens += usage?.promptTokens ?? 0;
      totals.completionTokens += usage?.completionTokens ?? 0;
      totals.totalTokens +=
        usage?.totalTokens ??
        (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0);
      // The cost is not summed here. Each call's cost is rounded to a whole
      // micro-USD, and adding rounded values drifts from the price of the
      // summed tokens (9 calls of 0.5 micro each: 9 vs 5). The run's cost is
      // therefore computed once, from its totals, by `runUsage`.
      if (cost !== null && cost.available) {
        totals.pricedCalls += 1;
      } else {
        totals.unpricedCalls += 1;
      }
    }

    this.spendLedger.settle(
      reservationId,
      cost !== null && cost.available ? cost : null,
    );
  }

  /** One model call's span, around the existing deadline race. */
  private recordModelCall(
    outcome: 'succeeded' | 'failed' | 'timed_out',
    durationMs: number,
    usage?: ModelUsage,
  ): void {
    if (!this.telemetry) {
      return;
    }

    const attributes: Record<string, unknown> = { model: this.model.id };

    if (outcome === 'succeeded' && usage !== undefined) {
      if (usage.promptTokens !== undefined) {
        attributes.promptTokens = usage.promptTokens;
      }

      if (usage.completionTokens !== undefined) {
        attributes.completionTokens = usage.completionTokens;
      }

      if (usage.totalTokens !== undefined) {
        attributes.totalTokens = usage.totalTokens;
      }
    }

    this.emitSpan(`model.call.${outcome}`, {
      durationMs,
      ...(outcome === 'succeeded' ? {} : { errorCode: 'MODEL_CALL' }),
      attributes,
    });
  }

  /** One tool call's span, from the registry's own observation. */
  private recordToolCall(
    observation: DispatchObservation | null,
    outcome: 'succeeded' | 'failed' | 'timed_out',
    durationMs: number,
  ): void {
    if (!this.telemetry) {
      return;
    }

    this.emitSpan(`tool.call.${outcome}`, {
      durationMs,
      attributes:
        observation === null
          ? {}
          : {
              tool: observation.tool,
              argumentStructure: observation.argumentStructure,
              outputStructure: observation.outputStructure,
            },
    });
  }

  /**
   * The final validator's span.
   *
   * Only codes and counts are recorded, never a violation message and never
   * the schedule: a message can quote a place, an item or a member.
   */
  private recordValidator(
    violations: readonly string[],
    durationMs: number,
  ): void {
    if (!this.telemetry) {
      return;
    }

    if (violations.length === 0) {
      this.emitSpan('validator.passed', {
        durationMs,
        attributes: { violationCount: 0 },
      });

      return;
    }

    this.emitSpan('validator.rejected', {
      durationMs,
      attributes: {
        ruleCodes: AgentLoop.ruleCodesOf(violations),
        violationCount: violations.length,
      },
    });
  }

  /** One repair round's span. The budget itself is never changed here. */
  private recordRepair(
    phase: 'requested' | 'exhausted',
    repairRound: number,
    violations: readonly string[],
    durationMs: number,
  ): void {
    if (!this.telemetry) {
      return;
    }

    if (phase === 'exhausted') {
      this.emitSpan('repair.exhausted', {
        durationMs,
        attributes: {
          repairRound,
          ruleCodes: AgentLoop.ruleCodesOf(violations),
          violationCount: violations.length,
        },
      });

      return;
    }

    this.emitSpan('repair.round.started', {
      durationMs,
      attributes: { repairRound },
    });
  }

  async run(
    userRequest: string,
    context: ToolContext,
  ): Promise<AgentRunResult> {
    const startedAt = this.now();
    const deadline = startedAt + AGENT_LIMITS.timeoutMs;
    const messages: ModelMessage[] = [{ role: 'user', content: userRequest }];
    const tools = toolDefinitions(this.registry);
    const toolCalls: { name: string; ok: boolean }[] = [];
    /**
     * How many calls were actually dispatched.
     *
     * It is incremented before the dispatch starts, never after it resolves,
     * so a call that times out still counts against the 12-call limit and
     * still appears in the record.
     */
    let dispatchedCount = 0;
    const warnings: string[] = [];
    /**
     * The run's own usage, accumulated call by call.
     *
     * It is a local of `run`, so two runs never share a total. A call's tokens
     * are added only when reported; its cost only when it could be priced.
     */
    const usage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      pricedCalls: 0,
      unpricedCalls: 0,
    };
    /**
     * One controller for the whole run.
     *
     * It is aborted when the deadline expires and when the run ends, so the
     * model provider, a retrying wrapper and an in-flight tool all learn that
     * nobody is waiting for their answer any more.
     */
    const runController = new AbortController();

    this.emitSpan('run.started');

    let draft: Record<string, unknown> | null = null;
    let repairRounds = 0;

    const logged = (result: Omit<AgentRunResult, 'usage'>): AgentRunResult => {
      // The run is over: anything still in flight is asked to stop. A normal
      // completion aborts nothing that matters, and a timeout aborts the very
      // work the run stopped waiting for.
      runController.abort();

      const durationMs = Math.max(0, this.now() - startedAt);

      // Exactly one terminal event per run: this function is the single exit
      // path of every return in `run`, so emitting here is what makes that
      // true. The event is decided by the run's own outcome, never by whether
      // the log write below succeeded.
      this.recordTerminal(
        {
          ...result,
          usage: { ...usage, costMicros: this.runCostMicros(usage) },
        },
        durationMs,
      );

      // One entry per run, on every exit path, built by the safe builder.
      try {
        this.onRunLogged?.(
          buildRunLogEntry(
            {
              runId: this.runLogIdentity.runId,
              requestId: this.runLogIdentity.requestId,
              userId: this.runLogIdentity.userId,
              groupId: this.runLogIdentity.groupId,
              model: this.model.id,
              status: result.status,
              limitReached: result.limitReached,
              toolCalls: result.toolCalls,
              repairRounds: result.repairRounds,
              durationMs,
            },
            {
              knownTools: SEVEN_TOOL_NAMES,
              maxToolCalls: AGENT_LIMITS.toolCalls,
            },
          ),
        );
      } catch {
        // The log is evidence, never a reason for a run to fail.
      }

      // The usage is attached here, at the single exit path, so every result
      // carries the run's own totals and no return can forget them.
      return {
        ...result,
        usage: {
          ...usage,
          costMicros: this.runCostMicros(usage),
        },
      };
    };

    const finish = (limitReached: AgentLimit): AgentRunResult => {
      if (limitReached !== null) {
        warnings.push(
          `Limit reached: ${limitReached}. The plan may be incomplete and is not validated.`,
        );
      }

      return logged({
        status:
          limitReached === null
            ? 'completed'
            : draft === null
              ? 'failed'
              : 'incomplete',
        draft,
        warnings,
        limitReached,
        toolCalls,
        repairRounds,
      });
    };

    for (;;) {
      if (this.now() >= deadline) {
        return finish('TIMEOUT');
      }

      // The cap is checked before anything is dispatched. A reservation that
      // is refused means the call is never made: enforcement is here, at the
      // one place calls happen, not in a dashboard.
      const reservation = reserveForModelCall(
        this.spendLedger,
        this.model.id,
        this.estimatePromptTokens(messages, tools),
      );

      if (!reservation.granted) {
        return finish('SPEND_CAP');
      }

      const modelStartedAt = this.telemetry?.mark();

      this.emitSpan('model.call.started', {
        attributes: { model: this.model.id },
      });

      const response = await this.withinDeadline(
        this.model.complete({
          system: SYSTEM_PROMPT,
          messages: [...messages],
          tools,
          timeoutMs: deadline - this.now(),
          signal: runController.signal,
        }),
        deadline,
        runController,
      );

      const modelDurationMs =
        modelStartedAt === undefined
          ? 0
          : (this.telemetry?.since(modelStartedAt) ?? 0);

      // A late answer cannot turn an expired run into a completed one.
      if (response === TIMED_OUT || this.now() >= deadline) {
        this.settleModelCall(reservation.reservationId, undefined, usage);
        this.recordModelCall('timed_out', modelDurationMs);

        return finish('TIMEOUT');
      }

      // A cancellation is not a provider failure: it ends the run as a
      // timeout, never as an error and never as a repair round.
      if (response.kind === 'cancelled') {
        this.settleModelCall(reservation.reservationId, undefined, usage);
        this.recordModelCall('timed_out', modelDurationMs);

        return finish('TIMEOUT');
      }

      if (response.kind === 'error') {
        this.settleModelCall(reservation.reservationId, undefined, usage);
        this.recordModelCall('failed', modelDurationMs);

        warnings.push(`The model provider failed: ${response.message}`);

        return logged({
          status: draft === null ? 'failed' : 'incomplete',
          draft,
          warnings,
          limitReached: null,
          toolCalls,
          repairRounds,
        });
      }

      // The call answered: one success span, with usage only if reported.
      // The reservation is settled with the same usage, so the cap counts the
      // real cost, not the estimate.
      this.settleModelCall(
        reservation.reservationId,
        'usage' in response ? response.usage : undefined,
        usage,
      );
      this.recordModelCall(
        'succeeded',
        modelDurationMs,
        'usage' in response ? response.usage : undefined,
      );

      if (response.kind === 'tool-calls') {
        // A duplicate call id would make a result ambiguous.
        const ids = response.calls.map((call) => call.id);

        if (new Set(ids).size !== ids.length) {
          warnings.push(
            'The model sent duplicate tool-call ids; the batch was rejected.',
          );

          return logged({
            status: draft === null ? 'failed' : 'incomplete',
            draft,
            warnings,
            limitReached: null,
            toolCalls,
            repairRounds,
          });
        }

        messages.push({
          role: 'assistant',
          content: '',
          toolCalls: response.calls.map((call) => ({
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            // Opaque provider token: echoed back, never interpreted.
            ...(call.signature === undefined
              ? {}
              : { signature: call.signature }),
          })),
        });

        for (const call of response.calls) {
          // The limit counts dispatches, not answers: a call that times out
          // was still dispatched. Checked before the dispatch, so a 13th call
          // is never sent.
          if (dispatchedCount >= AGENT_LIMITS.toolCalls) {
            return finish('TOOL_CALLS');
          }

          if (this.now() >= deadline) {
            return finish('TIMEOUT');
          }

          // Counted the moment dispatch starts. The entry is created only
          // once the outcome is known and is frozen, so a late settlement of
          // an abandoned dispatch cannot mutate the finished run's record.
          dispatchedCount += 1;

          const seq = dispatchedCount;

          const toolStartedAt = this.telemetry?.mark();
          let dispatchObservation: DispatchObservation | null = null;

          this.emitSpan('tool.call.started', {
            attributes: { tool: this.knownToolName(call.name) },
          });

          const dispatched = await this.withinDeadline(
            this.registry.dispatch(call.name, call.arguments, context, (o) => {
              dispatchObservation = o;
            }),
            deadline,
            runController,
          );

          const toolDurationMs =
            toolStartedAt === undefined
              ? 0
              : (this.telemetry?.since(toolStartedAt) ?? 0);

          if (dispatched === TIMED_OUT) {
            // Observed exactly once, as a timeout: the dispatch happened, but
            // its answer never arrived before the deadline. The entry is
            // frozen, so a late settlement cannot mutate it afterwards.
            toolCalls.push(Object.freeze({ name: call.name, ok: false }));
            this.recordToolCall(
              dispatchObservation,
              'timed_out',
              toolDurationMs,
            );
            this.observe({
              seq,
              id: call.id,
              name: call.name,
              arguments: call.arguments,
              ok: false,
              code: null,
              outcome: 'timeout',
            });

            return finish('TIMEOUT');
          }

          const result: ToolResult<unknown> = dispatched;

          toolCalls.push(Object.freeze({ name: call.name, ok: result.ok }));

          this.recordToolCall(
            dispatchObservation,
            result.ok ? 'succeeded' : 'failed',
            toolDurationMs,
          );

          // Observed where the call happens: a caller can log the real
          // sequence, never a reconstruction from the final plan.
          this.observe({
            seq,
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            ok: result.ok,
            code: result.ok ? null : result.code,
            outcome: result.ok ? 'ok' : 'error',
          });

          // The call answered, but too late: the result is recorded as what
          // it was, and the run still ends as a timeout rather than feeding
          // a post-deadline answer back to the model.
          if (this.now() >= deadline) {
            return finish('TIMEOUT');
          }

          messages.push({
            role: 'tool',
            content: JSON.stringify(result),
            toolCallId: call.id,
            toolName: call.name,
          });
        }

        // A budget is only useful if the model knows how much is left: a
        // silent cut-off wastes the remaining calls on exploration and ends
        // with no plan at all. The nudge is a plain user turn, so it never
        // changes how calls are counted.
        const remaining = AGENT_LIMITS.toolCalls - dispatchedCount;

        if (remaining > 0 && remaining <= TOOL_BUDGET_NUDGE_AT) {
          messages.push({
            role: 'user',
            content: `You have ${remaining} tool call${remaining === 1 ? '' : 's'} left. Return your best JSON plan now, unless one specific call is still essential.`,
          });
        }

        continue;
      }

      // A final answer: schema first, then business rules.
      const candidate = extractJson(response.content);

      let schemaValid = false;

      if (typeof candidate === 'object' && candidate !== null) {
        try {
          parseSchedule(candidate);
          schemaValid = true;
        } catch (error) {
          if (!(error instanceof InvalidScheduleError)) {
            throw error;
          }
        }
      }

      let violations: string[] = [];

      if (schemaValid) {
        draft = candidate as Record<string, unknown>;

        // A validator failure must never read as success.
        try {
          const validatorStartedAt = this.telemetry?.mark();

          const validated = await this.withinDeadline(
            this.validateDraft.validate(draft, context),
            deadline,
            runController,
          );

          if (validated === TIMED_OUT) {
            return finish('TIMEOUT');
          }

          violations = validated;

          this.recordValidator(
            violations,
            validatorStartedAt === undefined
              ? 0
              : (this.telemetry?.since(validatorStartedAt) ?? 0),
          );
        } catch {
          violations = ['VALIDATOR: the plan validator failed'];

          this.recordValidator(violations, 0);
        }
      } else {
        violations = ['SCHEMA: the plan is not a valid schedule'];
      }

      if (violations.length === 0 && schemaValid) {
        return finish(null);
      }

      if (repairRounds >= AGENT_LIMITS.repairRounds) {
        // The violations are the only explanation of why the draft is not
        // valid, and the run is about to end: keeping them in the warnings
        // makes the failure readable instead of just "a limit was reached".
        warnings.push(
          `Still not valid after ${repairRounds} repair round${repairRounds === 1 ? '' : 's'}: ${violations
            .slice(0, MAX_REPORTED_VIOLATIONS)
            .join(
              '; ',
            )}${violations.length > MAX_REPORTED_VIOLATIONS ? ` (+${violations.length - MAX_REPORTED_VIOLATIONS} more)` : ''}`,
        );

        this.recordRepair('exhausted', repairRounds, violations, 0);

        return finish('REPAIR_ROUNDS');
      }

      repairRounds += 1;

      const repairStartedAt = this.telemetry?.mark();

      messages.push({
        role: 'user',
        content: `Repair round ${repairRounds}: ${violations.join('; ')}. Reply with the corrected JSON plan.`,
      });

      this.recordRepair(
        'requested',
        repairRounds,
        violations,
        repairStartedAt === undefined
          ? 0
          : (this.telemetry?.since(repairStartedAt) ?? 0),
      );
    }
  }
}
