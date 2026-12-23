/**
 * The spending cap, and the ledger that enforces it.
 *
 * The brief asks for a chosen model, a spending cap, and the cost of one plan.
 * A cap is only real if something checks it before a call and stops the run
 * when it is reached, so this module is a **reservation ledger**, not a
 * dashboard number:
 *
 * 1. Before a model call, the caller reserves an estimate.
 * 2. The ledger refuses the reservation when it would push committed spend
 *    past the cap, so the call is never made.
 * 3. After the call, the caller settles the reservation with the actual cost
 *    (or releases it when the call failed without usage).
 *
 * Why a reservation rather than "check, then call, then add": two runs that
 * both check a cap with 1 unit left would both proceed and overspend. A
 * reservation is taken under one lock, so the second one sees the first one's
 * committed amount and is refused. That is the concurrency guarantee this
 * backend needs: one process, many simultaneous planning runs.
 *
 * The ledger is in memory, on purpose and with a stated limit: it is
 * per-process. Two API instances have two ledgers, so the cap is a per-instance
 * budget, not a global one. A global cap would need a shared counter (the
 * database); this module keeps the arithmetic and the policy testable and says
 * plainly what it does not cover.
 */

import {
  costOfUsage,
  priceOf,
  PRICING_TABLE_VERSION,
  type ModelCost,
} from './pricing.js';

/**
 * The default cap: 5 USD per process.
 *
 * It is chosen from the shape of a plan, not picked at random: one request
 * carries a few thousand tokens, so at the list price a plan costs a fraction
 * of a cent, and 5 USD is thousands of plans. It is a guard against a runaway
 * (a loop retrying forever, a bad deploy), not a budget limit for normal use.
 */
export const DEFAULT_CAP_USD = 5;

/** The cap policy, as configured. */
export interface SpendCapConfig {
  /** The cap in integer micro-USD. `0` means no cap. */
  readonly capMicros: number;
  readonly currency: 'USD';
  /**
   * What to do when a call's cost cannot be determined:
   * - `refuse`: do not make the call (the safe default),
   * - `allow`: make it and count it as unknown.
   */
  readonly whenCostUnknown: 'refuse' | 'allow';
  /** Where the cap came from, for the dashboard. Never a secret. */
  readonly source: string;
}

/** What the ledger currently knows. */
export interface SpendSnapshot {
  readonly capMicros: number;
  readonly currency: 'USD';
  /** Settled spend plus outstanding reservations. */
  readonly spentMicros: number;
  readonly reservedMicros: number;
  readonly remainingMicros: number;
  /** Whole percent of the cap used, 0-100. */
  readonly utilizationPercent: number;
  /** Calls whose cost could not be determined. */
  readonly unknownCostCalls: number;
  /** Whether a cap is actually configured. */
  readonly capped: boolean;
  readonly policy: 'refuse' | 'allow';
  readonly source: string;
  readonly tableVersion: string;
}

/** The answer to a reservation request. */
export type ReservationResult =
  | { readonly granted: true; readonly reservationId: string }
  | {
      readonly granted: false;
      readonly reason: 'CAP_REACHED' | 'COST_UNKNOWN';
      readonly snapshot: SpendSnapshot;
    };

export interface SpendLedger {
  /** Reserves an estimate for a call whose cost is known. */
  reserve(estimateMicros: number): ReservationResult;
  /**
   * Reserves for a call whose cost is not known, applying the policy.
   *
   * With `allow`, the estimate is reserved and the call proceeds; with
   * `refuse`, nothing is reserved and the call is not made.
   */
  reserveUnknown(estimateMicros: number): ReservationResult;
  /**
   * Settles a reservation with the real cost.
   *
   * `actual` may be null when the call produced no cost (a failure with no
   * usage): the reservation is then released, not settled as zero, so
   * `unknownCostCalls` says a call went uncounted.
   */
  settle(reservationId: string, actual: ModelCost | null): void;
  /** Releases a reservation that produced no call at all. */
  release(reservationId: string): void;
  snapshot(): SpendSnapshot;
}

/**
 * A conservative estimate for one call, in micro-USD, from its prompt size.
 *
 * The prompt is known before the call; the answer is not. The estimate prices
 * the prompt exactly and assumes a completion as long as the prompt, a
 * deliberately pessimistic guess for a planning call, so a reservation errs
 * towards refusing a call rather than overspending.
 */
export function estimateCallMicros(
  promptTokens: number,
  modelKey = 'gemini:gemini-3.5-flash-lite',
): number {
  const tokens = Math.max(0, Math.ceil(promptTokens));
  const cost = costOfUsage(modelKey, {
    promptTokens: tokens,
    completionTokens: tokens,
  });

  return cost.available ? cost.micros : 0;
}

/** Reads the cap from the environment, in USD, defaulting to the documented cap. */
export function spendCapFromEnv(env: NodeJS.ProcessEnv): SpendCapConfig {
  const raw = env.MODEL_SPEND_CAP_USD?.trim();
  const parsed = raw === undefined || raw === '' ? Number.NaN : Number(raw);
  const usd = Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CAP_USD;

  return {
    // Rounded once, at the boundary: everything inside is integer micros.
    capMicros: Math.round(usd * 1_000_000),
    currency: 'USD',
    whenCostUnknown:
      env.MODEL_SPEND_CAP_UNKNOWN_COST === 'allow' ? 'allow' : 'refuse',
    source:
      raw === undefined || raw === ''
        ? `default ${DEFAULT_CAP_USD} USD`
        : 'MODEL_SPEND_CAP_USD',
  };
}

/**
 * The in-memory ledger.
 *
 * Every mutation runs synchronously inside one function, which is what makes
 * the check-and-commit atomic in a single-threaded runtime: no `await` stands
 * between reading the committed total and writing the reservation, so two
 * concurrent runs cannot both see the same free space.
 */
export function createSpendLedger(config: SpendCapConfig): SpendLedger {
  const reservations = new Map<string, number>();
  let settledMicros = 0;
  let unknownCostCalls = 0;
  let sequence = 0;

  const reservedMicros = (): number =>
    [...reservations.values()].reduce((sum, value) => sum + value, 0);

  const snapshot = (): SpendSnapshot => {
    const reserved = reservedMicros();
    const spent = settledMicros + reserved;
    const capped = config.capMicros > 0;

    return {
      capMicros: config.capMicros,
      currency: config.currency,
      spentMicros: spent,
      reservedMicros: reserved,
      remainingMicros: capped
        ? Math.max(0, config.capMicros - spent)
        : Number.MAX_SAFE_INTEGER,
      utilizationPercent: capped
        ? Math.min(100, Math.floor((spent / config.capMicros) * 1000) / 10)
        : 0,
      unknownCostCalls,
      capped,
      policy: config.whenCostUnknown,
      source: config.source,
      tableVersion: PRICING_TABLE_VERSION,
    };
  };

  const take = (estimateMicros: number): ReservationResult => {
    const estimate = Math.max(0, Math.ceil(estimateMicros));
    const committed = settledMicros + reservedMicros();

    if (config.capMicros > 0 && committed + estimate > config.capMicros) {
      return { granted: false, reason: 'CAP_REACHED', snapshot: snapshot() };
    }

    sequence += 1;
    const reservationId = `reservation-${sequence}`;
    reservations.set(reservationId, estimate);

    return { granted: true, reservationId };
  };

  return {
    reserve: take,

    reserveUnknown(estimateMicros) {
      // No cap means nothing to enforce: an unknown price cannot overspend a
      // budget that does not exist, so the call proceeds and is counted.
      if (config.capMicros > 0 && config.whenCostUnknown === 'refuse') {
        return { granted: false, reason: 'COST_UNKNOWN', snapshot: snapshot() };
      }

      return take(estimateMicros);
    },

    settle(reservationId, actual) {
      if (!reservations.has(reservationId)) {
        return;
      }

      reservations.delete(reservationId);

      if (actual === null) {
        unknownCostCalls += 1;

        return;
      }

      // The actual cost may exceed the estimate: it is counted in full, so
      // the next reservation sees the truth even when the guess was low.
      settledMicros += actual.micros;
    },

    release(reservationId) {
      reservations.delete(reservationId);
    },

    snapshot,
  };
}

/**
 * The process's ledger.
 *
 * One per process, so every planning run shares one budget: a per-run ledger
 * would reset the cap on every request and enforce nothing. It is created on
 * first use from the environment, so a test can read the same object the loop
 * reserved against.
 */
let processLedger: SpendLedger | null = null;

export function processSpendLedger(): SpendLedger {
  processLedger ??= createSpendLedger(spendCapFromEnv(process.env));

  return processLedger;
}

/**
 * Reserves for one model call from what is known about it.
 * It is the single place the policy lives, so the loop and the tests agree:
 *
 * - A model the price table lists is reserved by a pessimistic estimate (its
 *   prompt is known, its answer is not). The cap decides.
 * - A model it does not list cannot be reserved for, because its cost cannot
 *   even be bounded. The `whenCostUnknown` policy decides, and `refuse` is the
 *   default: a cap that cannot count a call must not claim to have enforced it.
 */
export function reserveForModelCall(
  ledger: SpendLedger,
  modelKey: string,
  promptTokens: number,
): ReservationResult {
  if (priceOf(modelKey) === null) {
    return ledger.reserveUnknown(0);
  }

  return ledger.reserve(estimateCallMicros(promptTokens, modelKey));
}
