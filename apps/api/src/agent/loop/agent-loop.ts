import {
  parseSchedule,
  InvalidScheduleError,
} from '../../plans/domain/schedule.js';
import type { ToolContext, ToolResult } from '../tools/tool.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { RunLogEntry } from './run-log.js';
import { buildRunLogEntry } from './run-log.js';
import { SEVEN_TOOL_NAMES } from '../tools/registry.js';
import type {
  ModelMessage,
  ModelProvider,
  ToolDefinitionForModel,
} from '../port/model-provider.js';

/**
 * The agent loop.
 *
 * It owns the three hard limits of the contract, and it enforces them in code,
 * never through a prompt:
 *
 * - `repairRounds` (2): the initial generation is not a repair.
 * - `toolCalls` (12): every dispatch counts, including a failed one.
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

export type AgentLimit = 'REPAIR_ROUNDS' | 'TOOL_CALLS' | 'TIMEOUT' | null;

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
}

export interface DraftValidator {
  /** Returns the business violations of a schema-valid draft. */
  validate(draft: unknown, context: ToolContext): Promise<string[]>;
}

/**
 * One dispatched tool call, as it happened.
 *
 * `arguments` is exactly what the model sent, before the registry parsed it:
 * a log built from this callback therefore records the call the model really
 * made, never a reconstruction from the final plan. `ok`/`code` are the
 * registry's own outcome, so a failed call can never be logged as a success.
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
   * It is called at the point the call happens, with the model's raw
   * arguments and the registry's outcome, so a caller can record the real
   * execution sequence instead of inferring it afterwards. A throwing
   * observer never fails the run: the log is evidence, never a reason.
   */
  readonly onToolCall?: (call: ObservedToolCall) => void;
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
   * rejection cannot become an unhandled rejection.
   */
  private async withinDeadline<T>(
    work: Promise<T>,
    deadline: number,
  ): Promise<T | typeof TIMED_OUT> {
    const remaining = deadline - this.now();

    if (remaining <= 0) {
      work.catch(() => undefined);

      return TIMED_OUT;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), remaining);
      });

      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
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
    const warnings: string[] = [];

    let draft: Record<string, unknown> | null = null;
    let repairRounds = 0;

    const logged = (result: AgentRunResult): AgentRunResult => {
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
              durationMs: Math.max(0, this.now() - startedAt),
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

      return result;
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

      const response = await this.withinDeadline(
        this.model.complete({
          system: SYSTEM_PROMPT,
          messages: [...messages],
          tools,
          timeoutMs: deadline - this.now(),
        }),
        deadline,
      );

      // A late answer cannot turn an expired run into a completed one.
      if (response === TIMED_OUT || this.now() >= deadline) {
        return finish('TIMEOUT');
      }

      if (response.kind === 'error') {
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
          if (toolCalls.length >= AGENT_LIMITS.toolCalls) {
            return finish('TOOL_CALLS');
          }

          if (this.now() >= deadline) {
            return finish('TIMEOUT');
          }

          const dispatched = await this.withinDeadline(
            this.registry.dispatch(call.name, call.arguments, context),
            deadline,
          );

          if (dispatched === TIMED_OUT || this.now() >= deadline) {
            return finish('TIMEOUT');
          }

          const result: ToolResult<unknown> = dispatched;

          toolCalls.push({ name: call.name, ok: result.ok });

          // Observed where the call happens: a caller can log the real
          // sequence, never a reconstruction from the final plan.
          try {
            this.onToolCall?.({
              seq: toolCalls.length,
              id: call.id,
              name: call.name,
              arguments: call.arguments,
              ok: result.ok,
              code: result.ok ? null : result.code,
            });
          } catch {
            // The log is evidence, never a reason for a run to fail.
          }

          messages.push({
            role: 'tool',
            content: JSON.stringify(result),
            toolCallId: call.id,
            toolName: call.name,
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
          const validated = await this.withinDeadline(
            this.validateDraft.validate(draft, context),
            deadline,
          );

          if (validated === TIMED_OUT) {
            return finish('TIMEOUT');
          }

          violations = validated;
        } catch {
          violations = ['VALIDATOR: the plan validator failed'];
        }
      } else {
        violations = ['SCHEMA: the plan is not a valid schedule'];
      }

      if (violations.length === 0 && schemaValid) {
        return finish(null);
      }

      if (repairRounds >= AGENT_LIMITS.repairRounds) {
        return finish('REPAIR_ROUNDS');
      }

      repairRounds += 1;
      messages.push({
        role: 'user',
        content: `Repair round ${repairRounds}: ${violations.join('; ')}. Reply with the corrected JSON plan.`,
      });
    }
  }
}
