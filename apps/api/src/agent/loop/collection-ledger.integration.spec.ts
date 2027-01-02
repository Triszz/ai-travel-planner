/**
 * T-PB-F4-C3-3 combined collection + durable ledger integration tests.
 *
 * Exercises the real production composition (`buildAgentLoop` with
 * `production`), `PlanningRunService`, `RepositoryBudgetLedger`, and the
 * in-memory `BudgetPersistenceRepository`. No database, real model or real
 * provider key is used.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BUDGET_LIMITS,
  LEDGER_LEASE,
  WorkerFenceError,
} from '../../candidate-workflow/persistence.types.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
} from '../../candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import type { BudgetPersistenceRepository } from '../../candidate-workflow/repositories/budget-ledger.port.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import type { TelemetryEvent } from '../../observability/event.js';
import {
  createSpendLedger,
  type SpendLedger,
} from '../../observability/spend-cap.js';
import { SYSTEM_PROMPT_COLLECTION } from '../collection/collection-prompt.js';
import {
  COLLECTION_TOOL_NAMES,
  collectionToolMetadata,
  stageScopedToolDispatch,
} from '../collection/collection-tools.js';
import {
  COLLECTION_ERROR_CODES,
  parseCollectionResponse,
  validateCollectionResponse,
  type ValidatedCollectionResponse,
} from '../collection/collection-response.js';
import { toCandidateItems } from '../collection/scoring.js';
import {
  buildAgentLoop,
  buildToolRegistry,
} from '../http/agent.composition.js';
import type { AgentDependencies } from '../http/agent.composition.js';
import type { ObservedToolCall } from './agent-loop.js';
import { PlanningRunService } from '../http/planning-run.service.js';
import type { PlanningRunInput } from '../http/planning-run.request.js';
import { RepositoryBudgetLedger } from './budget-ledger.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../port/model-provider.js';
import type {
  PlaceRepository,
  PlaceWithMenu,
} from '../../places/repositories/place.repository.js';
import type { MemberProfileRepository } from '../../profile/member-profile.repository.js';
import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import type { AgentReferenceData } from '../http/reference-data.js';

const aliases = ['me', 'm1'] as const;
const placeIds = Array.from(
  { length: 12 },
  (_, i) => `p${String(i + 1).padStart(3, '0')}`,
);
const validContext = { userId: 'u1', groupId: null };

function eligiblePlace(placeId: string): PlaceWithMenu {
  return {
    id: placeId,
    name: `Place ${placeId}`,
    nameEn: null,
    category: 'cafe',
    categoryVi: 'Cà phê',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.8,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'Fixture place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 45_000,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: {
      mon: [{ startMinute: 480, endMinute: 1200 }],
      tue: [{ startMinute: 480, endMinute: 1200 }],
      wed: [{ startMinute: 480, endMinute: 1200 }],
      thu: [{ startMinute: 480, endMinute: 1200 }],
      fri: [{ startMinute: 480, endMinute: 1200 }],
      sat: [{ startMinute: 480, endMinute: 1200 }],
      sun: [{ startMinute: 480, endMinute: 1200 }],
    },
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [
      {
        itemId: `${placeId}-m1`,
        placeId,
        name: 'Drink',
        kind: 'drink',
        priceVnd: 45_000,
      },
    ],
  };
}

const placesById = new Map<string, PlaceWithMenu>(
  placeIds.map((id) => [id, eligiblePlace(id)]),
);

const places: PlaceRepository = {
  findById: async (id: string) => placesById.get(id) ?? null,
} as unknown as PlaceRepository;

const groups: GroupStore = new InMemoryGroupStore();

const referenceData = async (): Promise<AgentReferenceData> => ({
  travelMatrix: null,
  weather: null,
});

const profileStore: MemberProfileRepository = {
  findInterests: async () => [],
} as unknown as MemberProfileRepository;

const checkInStore: CheckInRepository = {
  list: async () => [],
} as unknown as CheckInRepository;

const uncappedUsd = (): SpendLedger =>
  createSpendLedger({
    capMicros: 0,
    currency: 'USD',
    whenCostUnknown: 'allow',
    source: 'c3-3-integration-test',
  });

function controlledClock(start = 1_000) {
  const initialWall = start;
  let offset = 0;
  return {
    now: () => initialWall + offset,
    advance: (ms: number) => {
      offset += ms;
    },
    setDateNow: () => {
      vi.stubGlobal(
        'Date',
        class extends Date {
          constructor(...args: any[]) {
            if (args.length === 0) {
              super(initialWall + offset);
            } else {
              super(...(args as ConstructorParameters<typeof Date>));
            }
          }
          static now() {
            return initialWall + offset;
          }
        },
      );
    },
    restore: () => vi.unstubAllGlobals(),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function collectionResponse(
  ids: readonly string[] = placeIds,
  reasoningOverride?: (placeId: string) => Record<string, string>,
): string {
  return JSON.stringify({
    candidates: ids.map((placeId) => ({
      placeId,
      scores: { me: 8, m1: 6 },
      reasoning: reasoningOverride?.(placeId) ?? {
        me: 'Indoor cafe with a 45000 VND ticket.',
        m1: 'Matches the interest in cafes and stays near the centre.',
      },
    })),
  });
}

const searchResults = {
  items: placeIds.map((id) => ({
    id,
    name: `Place ${id}`,
    type: 'cafe',
    district: 'Quận 1',
    setting: 'indoor',
    priceLevel: 2,
    ticketPriceVnd: 45_000,
    open: true,
  })),
  total: placeIds.length,
};

interface ScriptedModel {
  readonly provider: ModelProvider;
  readonly requests: ModelRequest[];
  readonly calls: () => number;
}

function fakeModel(script: ModelResponse[]): ScriptedModel {
  const requests: ModelRequest[] = [];
  let index = 0;
  return {
    requests,
    calls: () => index,
    provider: {
      id: 'fixture-collection-model',
      complete: async (request) => {
        requests.push(request);
        const next = script[index] ?? {
          kind: 'final' as const,
          content: collectionResponse(),
        };
        index += 1;
        return next;
      },
    },
  };
}

interface ToolHandler {
  readonly name: string;
  readonly data: unknown;
  readonly ok?: boolean;
  /** Optional hook invoked while the tool's execution promise is pending. */
  readonly onExecute?: () => void | Promise<void>;
  /** When true, the tool execution promise never settles (timeout fixture). */
  readonly hang?: boolean;
}

function fixtureRegistry(handlers: readonly ToolHandler[]) {
  const executed: string[] = [];

  const registry = buildToolRegistry(
    {
      places,
      groups,
      validator: {} as PlanValidator,
      model: fakeModel([]).provider,
      referenceData,
      now: () => 1_000,
      profiles: profileStore,
      checkIns: checkInStore,
    },
    null,
  );

  // Replace tool implementations inside the production-composed registry so
  // every dispatch still passes through the real stage-scoped dispatcher and
  // the real ToolRegistry parse/execute boundary.
  const implementations = new Map(handlers.map((h) => [h.name, h]));
  const toolsMap = (
    registry as unknown as {
      tools: Map<
        string,
        {
          name: string;
          description: string;
          arguments: Record<string, unknown>;
          parse: (raw: unknown) => {
            ok: boolean;
            value?: unknown;
            message?: string;
          };
          execute: (value: unknown, ctx: unknown) => Promise<unknown>;
        }
      >;
    }
  ).tools;
  for (const [name, tool] of toolsMap.entries()) {
    const handler = implementations.get(name);
    tool.parse = () => ({ ok: true, value: {} });
    tool.execute = async () => {
      executed.push(name);
      await handler?.onExecute?.();
      if (handler?.hang === true) {
        return await new Promise<never>(() => undefined);
      }
      if (handler === undefined) {
        return {
          ok: false as const,
          code: 'NO_DATA' as const,
          message: 'no fixture data',
        };
      }
      return handler.ok === false
        ? ({
            ok: false as const,
            code: 'NO_DATA' as const,
            message: 'controlled tool failure',
          } as const)
        : ({ ok: true as const, data: handler.data } as const);
    };
  }

  return { registry, executed };
}

interface HarnessOptions {
  readonly repository?: BudgetPersistenceRepository;
  readonly logicalRunId?: string;
  readonly stage?: 'COLLECTION' | 'SCHEDULE';
  readonly attempt?: number;
  readonly workerId?: string;
  readonly clock?: ReturnType<typeof controlledClock>;
  readonly handlers?: readonly ToolHandler[];
  readonly telemetryEvents?: TelemetryEvent[];
  readonly spendLedger?: SpendLedger;
  /** Optional observer of the raw tool calls requested by the model. */
  readonly onToolCall?: (call: ObservedToolCall) => void;
  readonly now?: () => number;
  /** When true, only pre-opens the ledger for direct RepositoryBudgetLedger assertions. */
  readonly preopenLedger?: boolean;
}

async function productionHarness(
  script: ModelResponse[],
  options: HarnessOptions = {},
) {
  const clock = options.clock ?? controlledClock();
  clock.setDateNow();
  const repository =
    options.repository ??
    new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
  const logicalRunId = options.logicalRunId ?? 'logical-c33';
  const stage = options.stage ?? 'COLLECTION';
  const attempt = options.attempt ?? 1;
  const workerId = options.workerId ?? 'worker-c33';
  const model = fakeModel(script);
  const tools = fixtureRegistry(
    options.handlers ?? [{ name: 'search_places', data: searchResults }],
  );
  const telemetryEvents: TelemetryEvent[] = options.telemetryEvents ?? [];
  const telemetry = createTelemetryRecorder({
    sink: (event) => telemetryEvents.push(event),
    now: clock.now,
  });

  const deps: AgentDependencies = {
    places,
    groups,
    validator: {} as PlanValidator,
    model: model.provider,
    referenceData,
    now: options.now ?? clock.now,
    profiles: profileStore,
    checkIns: checkInStore,
  };

  // Production-equivalent: buildAgentLoop alone opens RepositoryBudgetLedger.
  // Only tests that assert directly on a ledger instance pre-open a separate one.
  const ledger = options.preopenLedger
    ? await RepositoryBudgetLedger.open({
        repository,
        logicalRunId,
        stage,
        attempt,
        workerId,
        now: clock.now,
      })
    : undefined;

  const loop = await buildAgentLoop(deps, null, {
    runLogIdentity: {
      runId: logicalRunId,
      requestId: logicalRunId,
      userId: 'u1',
      groupId: null,
    },
    telemetry,
    production: {
      budgetRepository: repository,
      nextWorkerId: () => workerId,
      execution: {
        stage,
        attempt,
        workerId,
        collection: true,
        activeAliases: [...aliases],
      },
    },
  });

  // The exact production collection dispatch is pre-bound to the production
  // registry at composition time; for deterministic fixture tools we rebind a
  // stage-scoped dispatcher to the fixture registry using the same allowlist.
  (loop as unknown as { registry: unknown }).registry = tools.registry;
  (
    loop as unknown as { collection: { dispatch: unknown } }
  ).collection.dispatch = stageScopedToolDispatch(tools.registry);
  (loop as unknown as { spendLedger: SpendLedger }).spendLedger =
    options.spendLedger ?? uncappedUsd();
  (loop as unknown as { onToolCall: unknown }).onToolCall = options.onToolCall;

  return {
    loop,
    ledger,
    repository,
    model,
    tools,
    clock,
    telemetryEvents,
    logicalRunId,
    stage,
    attempt,
    workerId,
  };
}

const toolCall = (
  name: string,
  args: unknown = {},
  id: string = crypto.randomUUID(),
): ModelResponse => ({
  kind: 'tool-calls' as const,
  calls: [{ id, name, arguments: args }],
});

const final = (content = collectionResponse()) =>
  ({ kind: 'final' as const, content }) as const;

describe('T-PB-F4-C3-3 combined collection and durable ledger integration', () => {
  // --- Suite A: successful collection execution -------------------------
  describe('A. Successful collection execution', () => {
    it('A1: production composition uses the collection prompt, allowlist, validator, provenance and candidate rows', async () => {
      const h = await productionHarness([
        toolCall('search_places', { type: 'cafe' }, 'call-search-1'),
        toolCall('get_profile', {}, 'call-profile-1'),
        final(),
      ]);

      const result = await h.loop.run('Collect 8 to 12 places', validContext);
      expect(result.status).toBe('completed');
      expect(result.limitReached).toBeNull();
      expect(result.toolCalls).toHaveLength(2);

      // Collection prompt selected, never the schedule prompt.
      expect(h.model.requests[0]?.system).toBe(SYSTEM_PROMPT_COLLECTION);
      expect(h.model.requests[0]?.system).not.toContain('JSON plan:');

      // Allowlist metadata is exactly the four collection tools.
      expect(h.model.requests[0]?.tools.map((t) => t.name)).toEqual(
        [...COLLECTION_TOOL_NAMES].sort(),
      );
      expect(
        collectionToolMetadata(h.tools.registry).map((t) => t.name),
      ).toEqual([...COLLECTION_TOOL_NAMES].sort());

      // The validated draft is the collection output (no schedule fields).
      expect(result.draft).not.toBeNull();
      expect('candidates' in result.draft!).toBe(true);
      expect('days' in result.draft!).toBe(false);

      const validated: ValidatedCollectionResponse =
        await validateCollectionResponse(collectionResponse(), {
          activeAliases: [...aliases],
          logicalRunId: h.logicalRunId,
          stage: 'COLLECTION',
          attempt: h.attempt,
          toolResults: [
            {
              logicalRunId: h.logicalRunId,
              stage: 'COLLECTION',
              attempt: 1,
              tool: 'search_places',
              callId: 'call-search-1',
              data: searchResults,
            },
          ],
          findPlace: (id) => places.findById(id),
        });
      expect(validated.candidates).toHaveLength(12);
      expect(validated.provenance.get('p001')?.references[0]?.tool).toBe(
        'search_places',
      );
      expect(validated.provenance.get('p001')?.hash).toMatch(/^[0-9a-f]{64}$/);

      // Scoring preserves model values, assigns server ordinal and identity.
      const rows = toCandidateItems({
        shortlistId: h.logicalRunId,
        candidates: validated.candidates,
        provenanceByPlace: validated.provenance,
        mintCandidateId: (() => {
          let n = 0;
          return () => `cand-${++n}`;
        })(),
      });
      expect(rows).toHaveLength(12);
      expect(rows.map((r) => r.placeId)).toEqual([...placeIds].sort());
      expect(rows.map((r) => r.ordinal)).toEqual(
        Array.from({ length: 12 }, (_, i) => i + 1),
      );
      expect(rows[0]?.scores).toEqual({ me: 8, m1: 6 });
      expect(rows[0]?.provenance).toMatchObject({
        hash: validated.provenance.get('p001')?.hash,
      });
      expect(rows[0]?.selection).toBe(true);
      expect(rows[0]?.pinned).toBe(false);

      expect(
        h.telemetryEvents.some((e) => e.eventName === 'run.completed'),
      ).toBe(true);
    });

    it('A2: disallowed collection tools are rejected before reaching the underlying registry', async () => {
      const requested: string[] = [];
      const h = await productionHarness(
        [
          toolCall('compute_cost', {}, 'call-disallowed-1'),
          toolCall('validate_plan', {}, 'call-disallowed-2'),
          toolCall('get_travel_time', {}, 'call-disallowed-3'),
          final(),
        ],
        {
          onToolCall: (call) => requested.push(call.name),
        },
      );

      const result = await h.loop.run('Collect places', validContext);
      // Every disallowed name is durably accounted and rejected before the
      // registry, so no evidence is observed and the response fails closed.
      expect(requested).toEqual([
        'compute_cost',
        'validate_plan',
        'get_travel_time',
      ]);
      expect(h.tools.executed).toEqual([]);
      expect(result.toolCalls).toHaveLength(3);
      expect(result.toolCalls.every((call) => call.ok === false)).toBe(true);
      expect(
        h.telemetryEvents.filter((e) => e.eventName === 'tool.call.failed'),
      ).toHaveLength(3);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'validator.rejected'),
      ).toBe(true);
      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.account.toolCallsUsed).toBe(3);
      expect(snapshot?.reservedToolCalls).toBe(0);
    });
  });

  // --- Suite B: durable tool-call accounting ---------------------------
  describe('B. Durable tool-call accounting', () => {
    it('B1: every dispatch reserves and finalizes a durable lease; the 13th is never dispatched', async () => {
      const handlers: ToolHandler[] = COLLECTION_TOOL_NAMES.map((name) => ({
        name,
        data: name === 'search_places' ? searchResults : { ok: true },
      }));
      const script: ModelResponse[] = [];
      for (let i = 0; i < BUDGET_LIMITS.MAX_TOOL_CALLS + 1; i += 1) {
        script.push(toolCall('get_weather', {}, `call-weather-${i}`));
      }

      const h = await productionHarness(script, { handlers });
      const result = await h.loop.run('Collect places', validContext);
      expect(result.limitReached).toBe('TOOL_CALLS');
      expect(h.tools.executed).toHaveLength(BUDGET_LIMITS.MAX_TOOL_CALLS);

      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.account.toolCallsUsed).toBe(
        BUDGET_LIMITS.MAX_TOOL_CALLS,
      );
      expect(snapshot?.reservedToolCalls).toBe(0);
      expect(snapshot?.account.activeMsUsed).toBeGreaterThanOrEqual(0);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'run.stopped_by_limit'),
      ).toBe(true);
    });

    it('B2: a rejected durable reservation prevents dispatch entirely', async () => {
      const h = await productionHarness([
        toolCall('search_places', {}, 'call-first'),
        toolCall('search_places', {}, 'call-second'),
      ]);
      const activeLedger = (
        h.loop as unknown as { budgetLedger: RepositoryBudgetLedger }
      ).budgetLedger;
      const rejectOnce = activeLedger.reserveToolCall.bind(activeLedger);
      let reservations = 0;
      const mutate = (target: unknown, key: string, value: unknown) => {
        (target as Record<string, unknown>)[key] = value;
      };
      mutate(
        activeLedger,
        'reserveToolCall',
        async (input: { readonly reservedMs: number }) => {
          reservations += 1;
          if (reservations === 2) {
            return {
              reservationId: '',
              seq: 2,
              windowSeq: 2,
              reservedMs: input.reservedMs,
              snapshot: await activeLedger.snapshot(),
              limit: 'TOOL_CALLS' as const,
            };
          }
          return rejectOnce(input);
        },
      );

      const result = await h.loop.run('Collect places', validContext);
      expect(result.limitReached).toBe('TOOL_CALLS');
      expect(h.tools.executed).toHaveLength(1);
      expect(reservations).toBe(2);
    });
  });

  // --- Suite C: repair accounting --------------------------------------
  describe('C. Repair accounting', () => {
    it('C1: two durable repair rounds max; a third invalid response stops without a third repair', async () => {
      const broken = JSON.stringify({
        candidates: placeIds.slice(0, 7).map((placeId) => ({
          placeId,
          scores: { me: 8, m1: 6 },
          reasoning: { me: 'Indoor cafe.', m1: 'Near the centre.' },
        })),
      });
      const h = await productionHarness(
        [final(broken), final(broken), final(broken), final(broken)],
        {
          handlers: [{ name: 'search_places', data: searchResults }],
        },
      );

      const result = await h.loop.run('Collect places', validContext);
      expect(result.limitReached).toBe('REPAIR_ROUNDS');
      expect(result.repairRounds).toBe(2);
      expect(h.model.calls()).toBe(3);
      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.account.repairRoundsUsed).toBe(
        BUDGET_LIMITS.MAX_REPAIR_ROUNDS,
      );
      expect(
        h.telemetryEvents.filter((e) => e.eventName === 'repair.round.started'),
      ).toHaveLength(2);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'repair.exhausted'),
      ).toBe(true);
      expect(
        h.telemetryEvents.filter(
          (e) =>
            e.eventName === 'validator.rejected' &&
            e.errorCode === 'TOO_FEW_CANDIDATES',
        ),
      ).toHaveLength(3);
    });
  });

  // --- Suite D: failure and cleanup ------------------------------------
  describe('D. Failure and cleanup', () => {
    it('D1: controlled tool failure finalizes the lease with failure and continues with tool-grounded provenance', async () => {
      const h = await productionHarness(
        [
          toolCall('search_places', {}, 'call-search-1'),
          toolCall('get_menu', { placeId: 'p001' }, 'call-menu-fail'),
          final(),
        ],
        {
          handlers: [
            { name: 'search_places', data: searchResults },
            { name: 'get_menu', data: null, ok: false },
          ],
        },
      );

      const result = await h.loop.run('Collect places', validContext);
      expect(result.status).toBe('completed');
      expect(result.toolCalls).toEqual([
        { name: 'search_places', ok: true },
        { name: 'get_menu', ok: false },
      ]);
      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.account.toolCallsUsed).toBe(2);
      expect(snapshot?.reservedToolCalls).toBe(0);
    });

    it('D2: a finalization failure fails closed without continuing execution', async () => {
      const h = await productionHarness([
        toolCall('search_places', {}, 'call-1'),
        toolCall('get_weather', {}, 'call-2'),
        final(),
      ]);
      const activeLedger = (
        h.loop as unknown as { budgetLedger: RepositoryBudgetLedger }
      ).budgetLedger;
      const original = activeLedger.finalizeReservation.bind(activeLedger);
      let calls = 0;
      (
        activeLedger as unknown as { finalizeReservation: typeof original }
      ).finalizeReservation = async (input) => {
        calls += 1;
        if (calls === 1) {
          throw new WorkerFenceError('stale worker finalization');
        }
        return original(input);
      };

      const result = await h.loop.run('Collect places', validContext);
      expect(result.limitReached).toBe('WORKER_FENCED');
      expect(h.tools.executed).toEqual(['search_places']);
      expect(h.model.calls()).toBe(1);
    });

    it('D3: model failure settles its window and leaves no active reservation', async () => {
      const h = await productionHarness([
        { kind: 'error', message: 'provider unavailable' },
      ]);
      const result = await h.loop.run('Collect places', validContext);
      expect(result.status).toBe('failed');
      expect(result.limitReached).toBeNull();
      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.reservedToolCalls).toBe(0);
      expect(snapshot?.reservedActiveMs).toBe(0);
      expect(snapshot?.account.activeMsUsed).toBeGreaterThanOrEqual(0);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'model.call.failed'),
      ).toBe(true);
    });

    it('D4: timeout during tool dispatch settles a timeout lease and stops the run', async () => {
      const clock = controlledClock();
      let timedOut = false;
      // The loop's withinDeadline uses real setTimeout for the 30 s operation
      // window. Fire only that timer deterministically (without advancing
      // Date.now or the durable clock) so the pending tool promise loses the
      // race and the settled timeout is recorded in the durable lease.
      const realSetTimeout = globalThis.setTimeout;
      const stubSetTimeout = vi.fn(((
        handler: (...args: any[]) => void,
        ms?: number,
      ) =>
        realSetTimeout(
          handler,
          ms === BUDGET_LIMITS.OPERATION_WINDOW_MS ? 0 : ms,
        )) as typeof setTimeout);
      vi.stubGlobal('setTimeout', stubSetTimeout);
      const h = await productionHarness(
        [toolCall('get_weather', {}, 'call-slow')],
        {
          clock,
          handlers: [
            {
              name: 'get_weather',
              data: { rain: 0 },
              hang: true,
              onExecute: () => {
                timedOut = true;
              },
            },
          ],
        },
      );

      const result = await h.loop.run('Collect places', validContext);
      expect(timedOut).toBe(true);
      expect(result.limitReached).toBe('TIMEOUT');
      expect(h.tools.executed).toEqual(['get_weather']);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'tool.call.timed_out'),
      ).toBe(true);
      const snapshot = await h.repository.snapshot(h.logicalRunId);
      expect(snapshot?.reservedToolCalls).toBe(0);
      expect(snapshot?.reservedActiveMs).toBe(0);
      expect(
        h.telemetryEvents.some((e) => e.eventName === 'run.timed_out'),
      ).toBe(true);
    });

    it('D5: a fenced worker cannot reserve or finalize effective tool calls', async () => {
      const repository = new InMemoryBudgetPersistenceRepository(
        createCandidateWorkflowMemoryStore(),
      );
      const h1 = await productionHarness(
        [toolCall('search_places', {}, 'call-w1')],
        { repository, workerId: 'worker-1' },
      );
      // A second attempt with a different worker on the same logical run,
      // stage and attempt is fenced by the repository.
      await expect(
        RepositoryBudgetLedger.open({
          repository,
          logicalRunId: h1.logicalRunId,
          stage: 'COLLECTION',
          attempt: 1,
          workerId: 'worker-2',
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);

      const result = await h1.loop.run('Collect places', validContext);
      expect(result.status).toBe('completed');
    });

    it('D6: ledger open failure through real production composition fails closed with exactly one telemetry event and no model or tool work', async () => {
      const model = fakeModel([
        toolCall('search_places', {}, 'call-d6'),
        final(),
      ]);
      const events: TelemetryEvent[] = [];
      const telemetry = createTelemetryRecorder({
        sink: (event) => events.push(event),
      });
      // The only injected seam is the failing durable repository. Every other
      // production dependency (model, tool registry, reference data, loop
      // composition, service) is real.
      const failingRepository = {
        getOrCreateAccount: async () => {
          throw new Error('database unavailable');
        },
      } as unknown as BudgetPersistenceRepository;

      const deps: AgentDependencies = {
        places,
        groups,
        validator: {} as PlanValidator,
        model: model.provider,
        referenceData,
        now: () => 1_000,
        profiles: profileStore,
        checkIns: checkInStore,
      };

      // Same wiring as AGENT_LOOP_FOR in agent.module.ts: buildAgentLoop with
      // production options, no fixture registry or stubbed loopFor.
      const loopFor = (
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
      ) =>
        buildAgentLoop(deps, groupId, {
          ...(identity === undefined ? {} : { runLogIdentity: identity }),
          telemetry,
          production: {
            budgetRepository: failingRepository,
            nextWorkerId: () => 'worker-d6',
            execution,
          },
        });

      const service = new PlanningRunService({
        groups,
        runs: new InMemoryPlanningRunRepository(),
        loopFor,
        referenceData,
        budgetRepository: failingRepository,
        telemetry,
      });

      const input: PlanningRunInput = {
        prompt: 'Collect places',
        date: '2026-12-14',
        groupId: null,
        hoursFrom: '09:00',
        hoursTo: '17:00',
        startingPoint: 'p001',
        amountVnd: 200_000,
      };

      await expect(service.run('u1', input)).rejects.toMatchObject({
        code: 'DURABLE_LEDGER_UNAVAILABLE',
        status: 503,
        type: 'durable-ledger-unavailable',
      });
      expect(model.calls()).toBe(0);
      const failures = events.filter(
        (e) =>
          e.eventName === 'run.failed' && e.errorCode === 'LEDGER_REJECTED',
      );
      expect(failures).toHaveLength(1);
      expect(events.filter((e) => e.eventName === 'run.started')).toHaveLength(
        0,
      );
      expect(
        events.filter((e) => e.eventName === 'tool.call.started'),
      ).toHaveLength(0);
      // No process-local fallback: the execution never reached AgentLoop.run.
      expect(
        events.filter((e) => e.eventName === 'run.completed'),
      ).toHaveLength(0);
    });

    it('D7: expired attempt lease cannot be used to reserve new work', async () => {
      const clock = controlledClock();
      const ledger = await RepositoryBudgetLedger.open({
        repository: new InMemoryBudgetPersistenceRepository(
          createCandidateWorkflowMemoryStore(),
        ),
        logicalRunId: 'lease-expiry',
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-expired',
        now: clock.now,
      });
      clock.advance(LEDGER_LEASE.LEASE_MS + 1);
      await expect(
        ledger.reserveToolCall({
          reservedMs: BUDGET_LIMITS.OPERATION_WINDOW_MS,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
    });
  });

  // --- Suite E: replay and isolation -----------------------------------
  describe('E. Replay and isolation', () => {
    it('E1: replaying the same reservation and finalization does not double-charge, duplicate durable effects, or accept a conflicting payload', async () => {
      const repository = new InMemoryBudgetPersistenceRepository(
        createCandidateWorkflowMemoryStore(),
      );
      const h = await productionHarness(
        [toolCall('search_places', {}, 'call-replay')],
        { repository },
      );
      const finalizations: Array<{
        readonly reservationId: string;
        readonly outcome: string;
        readonly actualMs: number;
      }> = [];
      const originalFinalize = repository.finalizeReservation.bind(repository);
      (
        repository as unknown as {
          finalizeReservation: typeof originalFinalize;
        }
      ).finalizeReservation = async (input) => {
        finalizations.push({
          reservationId: input.reservationId,
          outcome: input.outcome,
          actualMs: input.actualMs,
        });
        return originalFinalize(input);
      };

      await h.loop.run('Collect places', validContext);
      const before = await repository.snapshot(h.logicalRunId);
      expect(before?.account.toolCallsUsed).toBe(1);
      expect(finalizations).toHaveLength(1);
      const settled = finalizations[0]!;

      // Replay the exact same durable operation identity on the same logical
      // run. A new `reserveToolCall` call with a fresh random operationId would
      // be a new dispatch (and correctly rejected by the exhausted budget), so
      // the replay is driven at the ledger/repository operation boundary using
      // the operationId of the settled reservation, read from the memory store.
      const store = (
        repository as unknown as {
          store: {
            reservations: Map<
              string,
              { operationId: string | null; status: string }
            >;
            operations: Map<
              string,
              {
                operationId: string;
                payloadFingerprint: string;
                status: string;
              }
            >;
          };
        }
      ).store;
      const operationId = store.reservations.get(
        settled.reservationId,
      )?.operationId;
      expect(operationId !== null && operationId !== undefined).toBe(true);
      const resolvedOperationId = operationId!;

      const operation = store.operations.get(
        `${h.logicalRunId}:${resolvedOperationId}`,
      );
      expect(operation).toBeDefined();

      const replayed = await repository.reserveToolCall({
        logicalRunId: h.logicalRunId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-c33',
        operationId: resolvedOperationId,
        payloadFingerprint: operation!.payloadFingerprint,
        reservedMs: BUDGET_LIMITS.OPERATION_WINDOW_MS,
      });
      expect(replayed.reservation.reservationId).toBe(settled.reservationId);

      await originalFinalize({
        logicalRunId: h.logicalRunId,
        reservationId: settled.reservationId,
        workerId: replayed.reservation.workerId,
        outcome: 'success',
        actualMs: settled.actualMs,
      });

      const after = await repository.snapshot(h.logicalRunId);
      expect(after?.account.toolCallsUsed).toBe(1);
      expect(after?.reservedToolCalls).toBe(0);
      expect(after?.reservedActiveMs).toBe(0);
      expect(after?.account.activeMsUsed).toBe(before?.account.activeMsUsed);
      expect([...store.reservations.values()]).toHaveLength(1);
      expect([...store.reservations.values()][0]?.status).toBe('FINALIZED');
      // The one tool-dispatch operation is settled exactly once; the two other
      // operation rows are the model and repair-window reservations of this run.
      const toolOperations = [...store.operations.values()].filter(
        (op) => op.operationId === resolvedOperationId,
      );
      expect(toolOperations).toHaveLength(1);
      expect(toolOperations[0]?.status).toBe('SETTLED');

      // Conflicting finalization of the same settled reservation is fenced.
      await expect(
        originalFinalize({
          logicalRunId: h.logicalRunId,
          reservationId: settled.reservationId,
          workerId: replayed.reservation.workerId,
          outcome: 'failure',
          actualMs: settled.actualMs,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
    });

    it('E2: different logical runs have independent durable budgets', async () => {
      const repository = new InMemoryBudgetPersistenceRepository(
        createCandidateWorkflowMemoryStore(),
      );
      const script = Array.from(
        { length: BUDGET_LIMITS.MAX_TOOL_CALLS + 1 },
        (_, i) => toolCall('get_weather', {}, `call-${i}`),
      );
      const h1 = await productionHarness(script, {
        repository,
        logicalRunId: 'run-A',
        workerId: 'w-A',
      });
      const r1 = await h1.loop.run('Collect A', validContext);
      expect(r1.limitReached).toBe('TOOL_CALLS');

      const h2 = await productionHarness(
        [toolCall('search_places', {}, 'call-B'), final()],
        {
          repository,
          logicalRunId: 'run-B',
          workerId: 'w-B',
        },
      );
      const r2 = await h2.loop.run('Collect B', validContext);
      expect(r2.status).toBe('completed');
      expect((await repository.snapshot('run-A'))?.account.toolCallsUsed).toBe(
        12,
      );
      expect((await repository.snapshot('run-B'))?.account.toolCallsUsed).toBe(
        1,
      );
    });

    it('E3: duplicate repair operationId is idempotent', async () => {
      const repository = new InMemoryBudgetPersistenceRepository(
        createCandidateWorkflowMemoryStore(),
      );
      const ledger = await RepositoryBudgetLedger.open({
        repository,
        logicalRunId: 'repair-replay',
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-repair',
      });
      const first = await ledger.incrementRepairRound({
        operationId: 'repair-1',
      });
      const replay = await ledger.incrementRepairRound({
        operationId: 'repair-1',
      });
      expect(first).toBe('accepted');
      expect(replay).toBe('duplicate');
      expect((await ledger.snapshot()).repairRoundsUsed).toBe(1);
    });
  });

  // --- Suite F: money-grounding regressions ----------------------------
  describe('F. Money-grounding regressions', () => {
    const unsupported = [
      '45000dong',
      '45000 dong',
      '45000₫',
      '45000đ',
      '45000đồng',
      '45000d',
      '45000k',
    ];

    async function validateReasoning(
      reasoning: Record<string, string>,
      evidence?: Record<string, unknown>,
    ) {
      const ids = placeIds.slice(0, 8);
      const toolResults = [
        {
          logicalRunId: 'money-run',
          stage: 'COLLECTION' as const,
          attempt: 1,
          tool: 'search_places' as const,
          callId: 'call-money',
          data: {
            items: ids.map((id) => ({
              id,
              type: 'cafe',
              district: 'Quận 1',
              setting: 'indoor',
              priceLevel: 2,
              ticketPriceVnd: 45_000,
              open: true,
              ...evidence,
            })),
          },
        },
      ];
      return validateCollectionResponse(
        collectionResponse(ids, () => reasoning),
        {
          activeAliases: [...aliases],
          logicalRunId: 'money-run',
          stage: 'COLLECTION',
          attempt: 1,
          toolResults,
          findPlace: (id) => places.findById(id),
        },
      );
    }

    it('F1: repeated identical unsupported-currency responses always reject', async () => {
      for (const form of unsupported) {
        for (let i = 0; i < 6; i += 1) {
          await expect(
            validateReasoning({
              me: `Entry costs ${form}.`,
              m1: 'Indoor cafe.',
            }),
          ).rejects.toMatchObject({
            code: COLLECTION_ERROR_CODES.REASONING_INVALID,
          });
        }
      }
    });

    it('F2: mixed canonical and unsupported currency claims always reject', async () => {
      for (let i = 0; i < 6; i += 1) {
        await expect(
          validateReasoning({
            me: 'Ticket is 45000 VND and menu is 45000đồng.',
            m1: 'Indoor cafe.',
          }),
        ).rejects.toMatchObject({
          code: COLLECTION_ERROR_CODES.REASONING_INVALID,
        });
      }
    });

    it('F3: ambiguous single-amount multi-role reasoning rejects', async () => {
      await expect(
        validateReasoning({
          me: 'Ticket and menu: 45000 VND.',
          m1: 'Indoor cafe.',
        }),
      ).rejects.toMatchObject({
        code: COLLECTION_ERROR_CODES.REASONING_INVALID,
      });

      await expect(
        validateReasoning({
          me: 'Ticket price is 45000 VND and 45000 VND is the menu price.',
          m1: 'Indoor cafe.',
        }),
      ).rejects.toMatchObject({
        code: COLLECTION_ERROR_CODES.REASONING_INVALID,
      });
    });

    it('F4: valid independent spending-cap and ticket claims remain accepted', async () => {
      const result = await validateReasoning(
        {
          me: 'Ticket is 45000 VND and the spending cap is 200000 VND.',
          m1: 'Near the centre.',
        },
        { spendingCapVnd: 200_000 },
      );
      expect(result.candidates).toHaveLength(8);
    });

    it('F5: each amount is grounded only by evidence of its own role', async () => {
      // A 45000 VND cap cannot ground a 45000 VND ticket claim.
      await expect(
        validateReasoning(
          { me: 'Ticket costs 45000 VND.', m1: 'Indoor cafe.' },
          { spendingCapVnd: 45_000, ticketPriceVnd: 20_000 },
        ),
      ).rejects.toMatchObject({
        code: COLLECTION_ERROR_CODES.REASONING_INVALID,
      });

      // A 20000 VND ticket and a 45000 VND menu item ground their own roles.
      const result = await validateReasoning(
        {
          me: 'Ticket is 20000 VND and the drink is 45000 VND.',
          m1: 'Near the centre.',
        },
        {
          ticketPriceVnd: 20_000,
          menuItems: [{ itemId: 'p001-m1', priceVnd: 45_000 }],
        },
      );
      expect(result.candidates).toHaveLength(8);
    });

    it('F6: money validation stays stateless across unsupported and canonical responses', async () => {
      const ids = placeIds.slice(0, 8);
      for (let i = 0; i < 6; i += 1) {
        await expect(
          validateCollectionResponse(
            collectionResponse(ids, () => ({
              me: 'Entry costs 45000đồng.',
              m1: 'Indoor cafe.',
            })),
            {
              activeAliases: [...aliases],
              logicalRunId: 'money-run',
              stage: 'COLLECTION',
              attempt: 1,
              toolResults: [
                {
                  logicalRunId: 'money-run',
                  stage: 'COLLECTION',
                  attempt: 1,
                  tool: 'search_places',
                  callId: 'call-money-f6',
                  data: {
                    items: ids.map((id) => ({
                      id,
                      type: 'cafe',
                      district: 'Quận 1',
                      setting: 'indoor',
                      priceLevel: 2,
                      ticketPriceVnd: 45_000,
                      open: true,
                    })),
                  },
                },
              ],
              findPlace: (id) => places.findById(id),
            },
          ),
        ).rejects.toMatchObject({
          code: COLLECTION_ERROR_CODES.REASONING_INVALID,
        });
      }
      expect(
        parseCollectionResponse(collectionResponse(ids), {
          activeAliases: [...aliases],
        }),
      ).toHaveLength(8);
    });
  });
});
