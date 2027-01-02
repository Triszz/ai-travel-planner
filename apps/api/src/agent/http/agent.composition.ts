import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { MemberProfileRepository } from '../../profile/member-profile.repository.js';
import type { PlaceRepository } from '../../places/repositories/place.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import type { Schedule } from '../../plans/domain/schedule.js';
import {
  InvalidScheduleError,
  parseSchedule,
} from '../../plans/domain/schedule.js';
import {
  checkPlanRules,
  type PlanRuleBudget,
  type PlanRuleMember,
  type PlanRuleRequest,
  type PlanRuleViolation,
} from '../domain/plan-rules.js';
import type { PlanStop } from '../domain/plan-stop.js';
import { menuOf } from '../domain/candidate.js';
import {
  buildParticipantAliases,
  type ParticipantAliases,
} from '../domain/member-aliases.js';
import { parseClockTime } from '../../places/domain/opening-hours.js';
import { travelMinutes } from '../domain/travel-matrix.js';
import { IncompleteRequestContextError } from '../domain/request-context.js';
import {
  missingRainCoverage,
  rainAt,
  type Weather,
} from '../domain/weather.js';
import { loadForecast, WeatherProviderError } from '../../weather/forecast.js';
import type { WeatherProvider } from '../../weather/weather-provider.js';
import type { ModelProvider } from '../port/model-provider.js';
import {
  AgentLoop,
  type AgentLoopOptions,
  type DraftValidator,
} from '../loop/agent-loop.js';
import {
  COLLECTION_DISALLOWED_TOOL_NAMES,
  COLLECTION_TOOL_NAMES,
  collectionToolMetadata,
  stageScopedToolDispatch,
} from '../collection/collection-tools.js';
import { SYSTEM_PROMPT_COLLECTION } from '../collection/collection-prompt.js';
import {
  CollectionResponseError,
  validateCollectionResponse,
} from '../collection/collection-response.js';
import { RepositoryBudgetLedger } from '../loop/budget-ledger.js';
import type { BudgetPersistenceRepository } from '../../candidate-workflow/repositories/budget-ledger.port.js';
import { ToolRegistry, SEVEN_TOOL_NAMES } from '../tools/registry.js';
import { computeCostTool } from '../tools/compute-cost.tool.js';
import { getMenuTool } from '../tools/get-menu.tool.js';
import { getProfileTool } from '../tools/get-profile.tool.js';
import { getTravelTimeTool } from '../tools/get-travel-time.tool.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';
import { searchPlacesTool } from '../tools/search-places.tool.js';
import { validatePlanTool } from '../tools/validate-plan.tool.js';
import type { ToolContext } from '../tools/tool.js';
import type { AgentReferenceData } from './reference-data.js';

/**
 * A schedule and a stop list are two views of the same plan.
 *
 * The tools speak `PlanStop[]`; the backend validator speaks `Schedule`. These
 * two functions are the only place that maps between them, so the mapping
 * exists once and both directions are tested.
 */
export function stopsToSchedule(
  stops: readonly PlanStop[],
  memberIds: readonly string[],
): Schedule {
  return {
    days: stops.map((stop) => ({
      date: stop.date,
      stops: [
        {
          placeId: stop.place,
          startAt: `${stop.date}T${stop.start}:00+07:00`,
          endAt: `${stop.date}T${stop.end}:00+07:00`,
          selectedItems: stop.items.map((item) => ({
            itemId: item.item,
            quantity: item.qty,
            memberIds: item.for === null ? [...memberIds] : [...item.for],
          })),
        },
      ],
    })),
  };
}

export function scheduleToStops(schedule: Schedule): PlanStop[] {
  return schedule.days.flatMap((day) =>
    day.stops.map((stop) => ({
      date: day.date,
      place: stop.placeId,
      start: stop.startAt.slice(11, 16),
      end: stop.endAt.slice(11, 16),
      items: stop.selectedItems.map((item) => ({
        item: item.itemId,
        qty: item.quantity,
        for: [...item.memberIds],
      })),
    })),
  );
}

export interface AgentDependencies {
  readonly places: PlaceRepository;
  readonly groups: GroupStore;
  readonly validator: PlanValidator;
  readonly model: ModelProvider;
  readonly referenceData: () => Promise<AgentReferenceData>;
  /**
   * The shared weather provider. Absent in the eval and the CLI, which read
   * the frozen `referenceData.weather` and never touch the network.
   */
  readonly weather?: WeatherProvider;
  readonly now: () => number;
  /**
   * The member profile store (T-A2-F2).
   *
   * Optional only because some compositions legitimately have no persisted
   * profile data (the offline CLI runs from files with synthetic `cli-*`
   * identities; unit tests build registries without a database). Absence
   * means profile data is **unavailable**, never "the member has no
   * interests": `get_profile` then answers `NO_DATA`, exactly as it does for
   * a repository failure (T-A2-F1 semantics). The HTTP composition always
   * passes the Prisma-backed store, so production `get_profile` returns the
   * same persisted interests the profile API writes, and a successful empty
   * query is `[]`.
   */
  readonly profiles?: MemberProfileRepository;
  /**
   * The persisted check-in store (T-A2 / B-F4-001, corrected by T-A2-F1).
   *
   * Optional only because some compositions legitimately have no persisted
   * check-in data (the offline CLI runs from files with synthetic `cli-*`
   * identities; unit tests build registries without a database). Absence
   * means visited-place data is **unavailable**, never "the member visited
   * nothing": `get_profile` then answers `NO_DATA`, exactly as it does for a
   * repository failure. The HTTP composition always passes the
   * Prisma-backed store, so production `get_profile` returns the member's
   * real persisted place IDs, and a successful empty query is `[]`.
   */
  readonly checkIns?: CheckInRepository;
}

/**
 * The participant aliases of one request (contract §2.2).
 *
 * `me` is always the caller; the group's active members then become
 * `m1`, `m2`, ... in a stable order, excluding the caller's own `me` slot.
 * A user id is never a key, so a model cannot name a raw id.
 *
 * The mapping itself lives in `domain/member-aliases.ts`, so `get_profile`,
 * `compute_cost` and `validate_plan` all resolve aliases identically. This
 * wrapper only supplies the group's membership.
 */
async function participantAliases(
  groups: GroupStore,
  groupId: string | null,
  userId: string,
): Promise<ParticipantAliases> {
  if (groupId === null) {
    return buildParticipantAliases(userId, []);
  }

  const group = await groups.findById(groupId);

  return buildParticipantAliases(userId, group?.members ?? []);
}

/** The weather the rules judge this request with; a failure is `NO_DATA`. */
async function weatherFor(
  deps: AgentDependencies,
  request: PlanRuleRequest,
  frozen: Weather | null,
): Promise<Weather | null> {
  if (deps.weather === undefined) {
    return frozen;
  }

  try {
    return await loadForecast(deps.weather, request.asOf, request.dates);
  } catch (error) {
    if (error instanceof WeatherProviderError) {
      throw new IncompleteRequestContextError(error.message);
    }

    throw error;
  }
}

/**
 * R-7: the request needs rain data the weather cannot supply.
 *
 * The evaluator rejects such a *request* before judging any plan
 * (`eval.mjs:308-315`), and `travel-eval/README.md:157-158` says the data is
 * wrong when an hour inside the forecast window has no value. Read as "dry"
 * instead, a plan would be reported as verified against weather that was never
 * known, so this is a data error (`NO_DATA`), not a violation (`RAIN`).
 *
 * Coverage is checked for the whole request hours window on every requested
 * date inside the forecast, exactly like the evaluator: it does not depend on
 * which places the draft happens to choose.
 */
function assertRainCoverage(
  request: PlanRuleRequest,
  weather: Weather | null,
): void {
  const fromMinute = parseClockTime(request.hours.from);
  const toMinute = parseClockTime(request.hours.to);

  // A malformed hours window is the request model's problem, already rejected
  // before this point; there is nothing to check against.
  if (fromMinute === null || toMinute === null) {
    return;
  }

  const missing = missingRainCoverage(weather, {
    asOf: request.asOf,
    dates: request.dates,
    fromMinute,
    toMinute,
  });

  if (missing !== null) {
    throw new IncompleteRequestContextError(
      missing.hour === null
        ? `No weather data for ${missing.date}, which is inside the forecast window.`
        : `No weather data for ${missing.date} hour ${missing.hour}, which is inside the forecast window.`,
    );
  }
}

/**
 * The rule request of one authenticated run, or why it cannot be built.
 *
 * Every field comes from the request's own context. Nothing is invented:
 *
 * - D-5 (M3-R4 audit). A missing budget is **not** an unlimited budget. The
 *   old fallback was `groupTotalVnd: Number.MAX_SAFE_INTEGER`, which made
 *   `OVER_TOTAL` inert and let a 9 billion VND individual plan read as
 *   passing. `travel-eval/README.md` and the evaluator
 *   (`travel-eval/eval.mjs:296-313`) treat `budget`, `hours` and
 *   `startingPoint` as mandatory request fields and reject a request without
 *   them, so a missing one is reported as `NO_DATA` instead.
 * - A missing `startingPoint` stays `null`, which means the trip before the
 *   first stop is not checked rather than assumed to be zero minutes. That is
 *   the rule layer's documented `null`, not a fabricated place id.
 */
type PlanRuleRequestResult =
  | { readonly ok: true; readonly request: PlanRuleRequest }
  | { readonly ok: false; readonly reason: string };

function planRuleRequest(
  context: ToolContext,
  members: readonly PlanRuleMember[],
  groupTotalVnd: number | null,
): PlanRuleRequestResult {
  if (!context.hours) {
    return {
      ok: false,
      reason: 'The request has no hours window, so the time rules cannot run.',
    };
  }

  // The forecast window starts on the planning date. The trip date is not a
  // substitute: it would move the window onto days nobody can forecast.
  if (context.asOf === undefined) {
    return {
      ok: false,
      reason: 'The request has no planning date, so the rain rule cannot run.',
    };
  }

  // An individual request is limited by its amount; an individual request with
  // no amount is incomplete data, not a plan without a limit.
  let budget: PlanRuleBudget;

  if (context.amountVnd !== undefined) {
    budget = { kind: 'individual', amountVnd: context.amountVnd };
  } else if (context.groupId === null) {
    return {
      ok: false,
      reason:
        'The individual request has no amount, so the budget rules cannot run.',
    };
  } else if (groupTotalVnd === null) {
    return {
      ok: false,
      reason: 'The group has no readable total budget.',
    };
  } else {
    budget = { kind: 'group', groupTotalVnd };
  }

  return {
    ok: true,
    request: {
      asOf: context.asOf,
      dates: [...(context.dates ?? [])],
      hours: context.hours,
      startingPoint: context.startingPoint ?? null,
      budget,
      members,
    },
  };
}

/**
 * Builds the seven-tool registry from the existing repositories.
 *
 * Every tool is registered exactly once, from the same source of truth the API
 * already uses: `PlaceRepository` for places and menus, `GroupStore` for
 * membership and caps, and `PlanValidator` for the final check. No tool gains
 * a parallel data path.
 */
export function buildToolRegistry(
  deps: AgentDependencies,
  groupId: string | null,
): ToolRegistry {
  const registry = new ToolRegistry();
  const { places, groups, referenceData, profiles, checkIns } = deps;

  registry.register(
    getProfileTool({
      findGroup: async (groupId) => {
        const group = await groups.findById(groupId);

        return group ? { id: group.id, budgetVnd: group.totalBudgetVnd } : null;
      },
      findMember: async (groupId, userId) => {
        const group = await groups.findById(groupId);
        const member = group?.members.find((entry) => entry.userId === userId);

        return member
          ? {
              groupId,
              userId: member.userId,
              status: member.status,
              spendingCapVnd: member.spendingCapVnd,
            }
          : null;
      },
      findMembers: async (groupId) => {
        const group = await groups.findById(groupId);

        return (group?.members ?? []).map((member) => ({
          groupId,
          userId: member.userId,
          status: member.status,
          spendingCapVnd: member.spendingCapVnd,
        }));
      },
      // The alias map is per request, so it is derived from the caller: the
      // tool is rebuilt for each request scope, and `me` is always that user.
      findAliases: async (userId) =>
        participantAliases(groups, groupId, userId),
      // D-5: the individual amount is the run's own, taken from the request
      // context the service filled. `null` means "not configured", and the
      // rule layer treats that as a data error rather than an unlimited
      // budget.
      findIndividualAmountVnd: async (context) => context.amountVnd ?? null,
      // The member's persisted interests, read through the same store the
      // profile API writes. `userId` here is already the alias-resolved
      // target, and the repository filters by that member; the interface
      // only ever exposes interests, never a name, email or hash.
      //
      // T-A2-F2: a composition without a profile store (the offline CLI,
      // unit-test harnesses) has *unavailable* profile data, not a member
      // with no interests. Throwing here reaches the tool's established
      // `NO_DATA` boundary — the same answer as a repository failure —
      // instead of falsely reporting `ok` with `interests: []`. A supplied
      // repository returning no row still yields `[]` (ok), per its contract.
      findInterests: async (userId) => {
        if (profiles === undefined) {
          throw new Error(
            'Profile data is unavailable: no member profile repository was supplied to this composition.',
          );
        }

        return profiles.findInterests(userId);
      },
      // T-A2 / B-F4-001: the member's persisted check-ins, projected to
      // place IDs only. `userId` here is already the alias-resolved target
      // (the tool resolves `me`/`m1`… before calling), and the repository
      // filters every query by that member.
      //
      // T-A2-F1: a composition without a check-in store (the offline CLI,
      // unit-test harnesses) has *unavailable* visited-place data, not an
      // empty history. Throwing here reaches the tool's established
      // `NO_DATA` boundary — the same answer as a repository failure —
      // instead of falsely reporting `ok` with `visitedPlaceIds: []`.
      // A supplied repository returning no rows still yields `[]` (ok).
      findVisitedPlaces: async (userId) => {
        if (checkIns === undefined) {
          throw new Error(
            'Visited-place data is unavailable: no check-in repository was supplied to this composition.',
          );
        }

        return (await checkIns.list(userId)).map((entry) => entry.placeId);
      },
    }),
  );

  registry.register(searchPlacesTool(places));

  registry.register(getMenuTool((placeId) => places.findById(placeId)));

  registry.register(
    getTravelTimeTool(async () => (await referenceData()).travelMatrix),
  );

  registry.register(
    getWeatherTool(
      deps.weather ?? (async () => (await referenceData()).weather),
    ),
  );

  registry.register(
    computeCostTool({
      findPlace: (placeId) => places.findById(placeId),
      findMembers: async (groupId) => {
        const group = await groups.findById(groupId);

        return (group?.members ?? []).map((member) => ({
          groupId,
          userId: member.userId,
          status: member.status,
          spendingCapVnd: member.spendingCapVnd,
        }));
      },
      findGroup: async (groupId) => {
        const group = await groups.findById(groupId);

        return group ? { id: group.id, budgetVnd: group.totalBudgetVnd } : null;
      },
      // D-2: `for` takes request aliases, so `compute_cost` receives the same
      // alias map `get_profile` uses, built once per request scope.
      findAliases: async (userId) =>
        participantAliases(groups, groupId, userId),
    }),
  );

  registry.register(
    validatePlanTool({
      validate: async (stops, context) => {
        // The rules run against this request's own context, never a
        // fabricated plan id: there is no persisted plan to look up.
        const members = await planRuleMembers(groups, context);
        const { travelMatrix, weather: frozen } = await referenceData();
        const group =
          context.groupId === null
            ? null
            : await groups.findById(context.groupId);

        const prepared = planRuleRequest(
          context,
          members,
          group?.totalBudgetVnd ?? null,
        );

        // D-5: a request missing a mandatory field is a data error. Throwing
        // here reaches the tool's `NO_DATA` boundary; inventing a limit would
        // silently disable the rule the model is asking about.
        if (!prepared.ok) {
          throw new IncompleteRequestContextError(prepared.reason);
        }

        // R-7: the same boundary answers for weather the request needs and the
        // data cannot decide. Reported as `NO_DATA`, never as a silent pass.
        const weather = await weatherFor(deps, prepared.request, frozen);
        assertRainCoverage(prepared.request, weather);

        const outcome = await checkPlanRules(stops, prepared.request, {
          findPlace: (placeId) => places.findById(placeId),
          travelMinutes: async (from, to) => {
            if (!travelMatrix) return null;
            const found = travelMinutes(travelMatrix, from, to);
            return found.kind === 'found' ? found.minutes : null;
          },
          rainAt: async (date, hour) => {
            if (!weather) return null;
            const found = rainAt(weather, date, hour);
            return found.kind === 'found' ? found.percent : null;
          },
        });

        return {
          passed: outcome.passed,
          violations: outcome.violations.map(toToolViolation),
        };
      },
    }),
  );

  registry.assertComplete();

  return registry;
}

/** The participants of the request, with caps, as the rules need them. */
async function planRuleMembers(
  groups: GroupStore,
  context: ToolContext,
): Promise<PlanRuleMember[]> {
  if (context.groupId === null) {
    return [{ alias: 'me', userId: context.userId, capVnd: null }];
  }

  const aliases = await participantAliases(
    groups,
    context.groupId,
    context.userId,
  );
  const group = await groups.findById(context.groupId);
  const caps = new Map(
    (group?.members ?? []).map((member) => [
      member.userId,
      member.spendingCapVnd,
    ]),
  );

  return [...aliases.entries()]
    .sort(([a], [b]) => (a === 'me' ? -1 : b === 'me' ? 1 : a.localeCompare(b)))
    .map(([alias, userId]) => ({
      alias,
      userId,
      capVnd: caps.get(userId) ?? null,
    }));
}

/**
 * The rule layer's violation, in the tool's result vocabulary.
 *
 * Every optional field is copied only when it is present, so a whole-plan
 * violation stays `{ rule, message }` and never gains a fabricated `stop` or
 * `memberId` (contract §3.7). D-6 (M3-R4 audit): `memberId` was dropped here,
 * which left the model unable to say *which* member the violation was about.
 */
function toToolViolation(violation: PlanRuleViolation) {
  return {
    rule: violation.rule,
    message: violation.message,
    ...(violation.stop === null ? {} : { stop: violation.stop }),
    ...(violation.memberId === undefined
      ? {}
      : { memberId: violation.memberId }),
  };
}

/**
 * The draft validator the loop must have: the backend's own rules.
 *
 * The loop's draft is a `Schedule`-shaped object, so it is mapped to stops and
 * evaluated by the same deterministic rules `validate_plan` uses. Nothing is
 * looked up by plan id: an unsaved draft has no persisted plan.
 */
export function buildDraftValidator(
  deps: AgentDependencies,
  groupId: string | null,
): DraftValidator {
  return {
    validate: async (draft, context) => {
      let stops: PlanStop[];

      try {
        stops = scheduleToStops(parseSchedule(draft));
      } catch (error) {
        if (!(error instanceof InvalidScheduleError)) {
          throw error;
        }

        return [
          `SCHEMA: ${error.issues[0]?.message ?? 'the plan is not a valid schedule'}`,
        ];
      }

      // The draft belongs to the authenticated caller: the same context the
      // tools see, so `memberIds` resolve and the budget rules actually run.
      const requestContext: ToolContext = { ...context, groupId };
      const members = await planRuleMembers(deps.groups, requestContext);
      const { travelMatrix, weather: frozen } = await deps.referenceData();
      const group =
        groupId === null ? null : await deps.groups.findById(groupId);

      const prepared = planRuleRequest(
        requestContext,
        members,
        group?.totalBudgetVnd ?? null,
      );

      // D-5: the loop must not report a draft as validated against a context
      // that does not exist. A missing amount or hours window becomes a
      // violation string, so the run is `incomplete`, never `completed`.
      if (!prepared.ok) {
        return [`NO_DATA: ${prepared.reason}`];
      }

      // R-7: weather the request needs and the data cannot decide is the same
      // kind of data error as a missing budget: `incomplete`, never a pass.
      let weather: Weather | null;

      try {
        weather = await weatherFor(deps, prepared.request, frozen);
        assertRainCoverage(prepared.request, weather);
      } catch (error) {
        if (error instanceof IncompleteRequestContextError) {
          return [`NO_DATA: ${error.reason}`];
        }

        throw error;
      }

      const outcome = await checkPlanRules(stops, prepared.request, {
        findPlace: (placeId) => deps.places.findById(placeId),
        travelMinutes: async (from, to) => {
          if (!travelMatrix) return null;
          const found = travelMinutes(travelMatrix, from, to);
          return found.kind === 'found' ? found.minutes : null;
        },
        rainAt: async (date, hour) => {
          if (!weather) return null;
          const found = rainAt(weather, date, hour);
          return found.kind === 'found' ? found.percent : null;
        },
      });

      const messages = outcome.violations.map((violation) => {
        // The stop number and the member are what makes a violation
        // actionable: several stops can fail the same rule with the same
        // wording, and three identical lines leave the model no way to know
        // which stop to fix.
        const where =
          violation.stop === null
            ? ''
            : ` at stop ${violation.stop}${violation.memberId === undefined ? '' : ` for member ${violation.memberId}`}`;

        return `${violation.rule}${where}: ${violation.message}`;
      });

      const needsHint = new Set<string>([
        'ITEM_NOT_FOUND',
        'NO_ITEM',
        'OVER_CAP',
        'OVER_AMOUNT',
      ]);

      if (!outcome.violations.some((v) => needsHint.has(v.rule))) {
        return messages;
      }

      const caps = members
        .map((m) => m.capVnd)
        .filter((c): c is number => c !== null);
      const limit =
        prepared.request.budget.kind === 'individual'
          ? prepared.request.budget.amountVnd
          : caps.length > 0
            ? Math.min(...caps)
            : Infinity;

      const placeIds = new Set(stops.map((s) => s.place));

      if (context.startingPoint) {
        placeIds.add(context.startingPoint);
      }

      const hints: string[] = [];

      for (const placeId of placeIds) {
        const place = await deps.places.findById(placeId);

        if (!place) {
          continue;
        }

        const usable = menuOf(place.menuItems)
          .filter((e) => e.priceVnd <= limit)
          .map((e) => `${e.itemId} (${e.priceVnd} VND)`);

        hints.push(
          usable.length > 0
            ? `Valid item ids at ${placeId} within the limit: ${usable.join(', ')}. Every member needs one at each stop.`
            : `${placeId} has no item within the limit: use another place.`,
        );
      }

      return [...messages, ...hints];
    },
  };
}

/**
 * Production-only durable ledger and collection policy composition.
 *
 * Opens the `RepositoryBudgetLedger` with the server-derived identity before
 * returning any loop. Initialization failure throws: production must never
 * degrade into `executeLegacy` or unmetered dispatch. Every limit comes from
 * `BUDGET_LIMITS` through `RepositoryBudgetLedger`; no local counters are
 * introduced here.
 */
export interface ProductionExecutionOptions {
  readonly budgetRepository: BudgetPersistenceRepository;
  readonly nextWorkerId: () => string;
  /** Stage identity is server-derived; never read from the request body. */
  readonly execution?: {
    readonly stage: 'COLLECTION' | 'SCHEDULE';
    readonly attempt: number;
    readonly workerId?: string;
    /** Opt into the frozen collection workflow for this stage attempt. */
    readonly collection?: boolean;
    readonly activeAliases?: readonly string[];
  };
}

/**
 * The one agent loop of the application, wired once per request scope.
 *
 * Returns a promise only when production execution is requested, so the
 * durable ledger's async `open()` can complete before any model or tool work.
 * All legacy callers keep receiving an `AgentLoop` synchronously.
 */
export function buildAgentLoop(
  deps: AgentDependencies,
  groupId: string | null,
  options: {
    readonly runLogIdentity?: AgentLoopOptions['runLogIdentity'];
    readonly onRunLogged?: AgentLoopOptions['onRunLogged'];
    readonly telemetry?: AgentLoopOptions['telemetry'];
    readonly production?: ProductionExecutionOptions;
    /**
     * Optional durable logical-run budget. C3-1 preserves the injection seam
     * only: no runtime provider constructs one until C3-3 orchestration.
     */
    readonly budgetLedger?: AgentLoopOptions['budgetLedger'];
    readonly initialBudget?: AgentLoopOptions['initialBudget'];
    readonly remainingDurationMs?: AgentLoopOptions['remainingDurationMs'];
  } = {},
): AgentLoop | Promise<AgentLoop> {
  if (options.production !== undefined) {
    return buildProductionLedger(
      options.production,
      options.runLogIdentity?.runId,
      deps,
      groupId,
    ).then((ledgerOptions) =>
      constructLoop(deps, groupId, options, ledgerOptions),
    );
  }

  return constructLoop(deps, groupId, options, {});
}

function constructLoop(
  deps: AgentDependencies,
  groupId: string | null,
  options: {
    readonly runLogIdentity?: AgentLoopOptions['runLogIdentity'];
    readonly onRunLogged?: AgentLoopOptions['onRunLogged'];
    readonly telemetry?: AgentLoopOptions['telemetry'];
    readonly production?: ProductionExecutionOptions;
    readonly budgetLedger?: AgentLoopOptions['budgetLedger'];
    readonly initialBudget?: AgentLoopOptions['initialBudget'];
    readonly remainingDurationMs?: AgentLoopOptions['remainingDurationMs'];
  },
  ledgerOptions: Pick<
    AgentLoopOptions,
    'budgetLedger' | 'initialBudget' | 'remainingDurationMs' | 'collection'
  >,
): AgentLoop {
  return new AgentLoop({
    model: deps.model,
    registry: buildToolRegistry(deps, groupId),
    now: deps.now,
    validateDraft: buildDraftValidator(deps, groupId),
    ...(options.runLogIdentity === undefined
      ? {}
      : { runLogIdentity: options.runLogIdentity }),
    ...(options.onRunLogged === undefined
      ? {}
      : { onRunLogged: options.onRunLogged }),
    ...(options.telemetry === undefined
      ? {}
      : { telemetry: options.telemetry }),
    ...(options.budgetLedger === undefined
      ? {}
      : { budgetLedger: options.budgetLedger }),
    ...(options.initialBudget === undefined
      ? {}
      : { initialBudget: options.initialBudget }),
    ...(options.remainingDurationMs === undefined
      ? {}
      : { remainingDurationMs: options.remainingDurationMs }),
    ...ledgerOptions,
  });
}

async function buildProductionLedger(
  production: ProductionExecutionOptions,
  logicalRunId: string | undefined,
  deps: AgentDependencies,
  groupId: string | null,
): Promise<
  Pick<
    AgentLoopOptions,
    'budgetLedger' | 'initialBudget' | 'remainingDurationMs' | 'collection'
  >
> {
  const fail = (reason: string): never => {
    throw new Error(`Durable budget ledger initialization failed: ${reason}`);
  };

  if (logicalRunId === undefined || logicalRunId === '') {
    return fail('missing server-derived logicalRunId');
  }

  const execution = production.execution;
  const stage = execution?.stage ?? 'COLLECTION';
  const attempt = execution?.attempt ?? 1;
  const workerId = execution?.workerId ?? production.nextWorkerId();

  if (!Number.isInteger(attempt) || attempt < 1) {
    return fail('invalid server-derived attempt number');
  }

  if (typeof workerId !== 'string' || workerId.trim() === '') {
    return fail('missing server-derived workerId');
  }

  // Build the frozen allowlists from their single sources of truth, check their
  // complement, and derive both model-facing metadata and stage-scoped dispatch
  // from the same registry so the three cannot drift.
  const registry = buildToolRegistry(deps, groupId);
  const collection = execution?.collection === true;
  const scoped = collection ? stageScopedToolDispatch(registry) : null;
  const allowedToolNames = scoped?.allowed ?? [];
  const metadata = collection ? collectionToolMetadata(registry) : [];

  if (
    scoped !== null &&
    (metadata.length !== allowedToolNames.length ||
      metadata.some((tool) => !allowedToolNames.includes(tool.name as never)) ||
      allowedToolNames.length + COLLECTION_DISALLOWED_TOOL_NAMES.length !==
        SEVEN_TOOL_NAMES.length)
  ) {
    return fail('inconsistent collection tool allowlists');
  }

  let ledger: RepositoryBudgetLedger;

  try {
    ledger = await RepositoryBudgetLedger.open({
      repository: production.budgetRepository,
      logicalRunId,
      stage,
      attempt,
      workerId,
      now: deps.now,
    });
  } catch (error) {
    return fail(
      error instanceof Error ? error.name : 'RepositoryBudgetLedger.open',
    );
  }

  if (!collection || scoped === null) {
    return {
      budgetLedger: ledger,
      initialBudget: ledger.initialBudget,
      remainingDurationMs: ledger.remainingDurationMs.bind(ledger),
    };
  }

  // Tool evidence is collected from successful dispatches in this stage only.
  // The validator is constructed per response below with the fresh list.
  const toolResults: import('../collection/provenance.js').ToolEvidenceSource[] =
    [];
  const activeAliases = [...new Set(execution?.activeAliases ?? ['me'])].sort();

  return {
    budgetLedger: ledger,
    initialBudget: ledger.initialBudget,
    remainingDurationMs: ledger.remainingDurationMs.bind(ledger),
    collection: {
      systemPrompt: SYSTEM_PROMPT_COLLECTION,
      allowedToolNames: COLLECTION_TOOL_NAMES,
      dispatch: scoped,
      validateResponse: async (content: string) => {
        try {
          const result = await validateCollectionResponse(content, {
            activeAliases,
            logicalRunId,
            stage,
            attempt,
            toolResults,
            findPlace: (placeId) => deps.places.findById(placeId),
          });

          return Object.freeze({
            violations: [],
            code: null,
            result: Object.freeze({
              candidates: result.candidates,
              provenance: result.provenance,
              eligibilityByPlace: result.eligibilityByPlace,
            }),
          });
        } catch (error) {
          if (error instanceof CollectionResponseError) {
            return Object.freeze({
              violations: [`${error.code}: ${error.message}`],
              code: error.code,
            });
          }

          throw error;
        }
      },
      observeToolResult: (source) => {
        toolResults.push(source);
      },
    },
  };
}
