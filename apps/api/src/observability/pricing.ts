/**
 * The price table, and the cost of one model call.
 *
 * Money is never a float here. A price is integer **micro-USD** (1 USD =
 * 1_000_000), and a cost is a whole number of micro-USD, so a sum over a run is
 * exact and two runs of the same tokens cost exactly the same.
 *
 * The table is versioned. A run's cost is interpretable later only if the
 * prices it was computed with can still be found, so every entry names the
 * table version it belongs to, and a change is a new version rather than an
 * edit of an old number.
 *
 * What is recorded, per entry:
 *
 * - the provider and the **exact** model id (`gemini:gemini-3.5-flash-lite`),
 *   because a family name is not a price;
 * - input and output prices separately, in USD per 1M tokens, because
 *   providers charge them differently;
 * - the source URL and the date the price was checked;
 * - the basis: `list-price` means the published paid price, which is what the
 *   arithmetic below uses.
 *
 * The computed cost is the list-price value of the tokens used, a
 * conservative upper bound rather than necessarily an invoice. A free-tier
 * deployment may pay nothing while the cap still tracks its list-price value.
 * `freeTierNote` records any applicable free-tier qualification.
 */
export const PRICING_TABLE_VERSION = '2026-12-24.1';

/** One price, for one provider and one exact model id. */
export interface ModelPrice {
  readonly provider: string;
  /** The exact model identifier, never a family or a prefix. */
  readonly modelId: string;
  /** USD per 1M input (prompt) tokens. */
  readonly inputUsdPerMillion: number;
  /** USD per 1M output (completion) tokens. */
  readonly outputUsdPerMillion: number;
  /** `list-price`: the published paid price, not a discount or an estimate. */
  readonly basis: 'list-price';
  /** Where the price came from, and when it was read. */
  readonly sourceUrl: string;
  readonly verifiedOn: string;
  /** Whether the deployment actually runs this model for free today. */
  readonly freeTierNote: string | null;
}

const GEMINI_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing';
const DEEPSEEK_PRICING_URL =
  'https://api-docs.deepseek.com/quick_start/pricing';
/**
 * The table. Keys are `<provider>:<modelId>`, the same shape the telemetry's
 * `model` attribute carries (`gemini:gemini-3.5-flash-lite`).
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'gemini:gemini-3.5-flash-lite': {
    provider: 'gemini',
    modelId: 'gemini-3.5-flash-lite',
    inputUsdPerMillion: 0.3,
    outputUsdPerMillion: 2.5,
    basis: 'list-price',
    sourceUrl: GEMINI_PRICING_URL,
    verifiedOn: '2026-12-13',
    freeTierNote:
      'The Free Tier bills nothing for this model; this is the paid list price.',
  },
  'deepseek:deepseek-flash': {
    provider: 'deepseek',
    modelId: 'deepseek-flash',
    inputUsdPerMillion: 0.3,
    outputUsdPerMillion: 1.2,
    basis: 'list-price',
    sourceUrl: DEEPSEEK_PRICING_URL,
    verifiedOn: '2026-12-24',
    freeTierNote: null,
  },
};

/** Why a cost is unknown. Never a number, never zero. */
export type CostUnavailableReason =
  'UNKNOWN_MODEL' | 'NO_USAGE' | 'UNKNOWN_TOKEN_SPLIT';

export interface ModelCost {
  readonly available: true;
  /** Integer micro-USD. */
  readonly micros: number;
  readonly currency: 'USD';
  readonly tableVersion: string;
  readonly modelKey: string;
}

export interface ModelCostUnavailable {
  readonly available: false;
  readonly reason: CostUnavailableReason;
}

/** The price of one model key, or null if the table does not list it. */
export function priceOf(modelKey: string): ModelPrice | null {
  return MODEL_PRICES[modelKey] ?? null;
}

/** `175000` micros as `"$0.175"`, for a display. Never used for arithmetic. */
export function formatMicroUsd(micros: number): string {
  const sign = micros < 0 ? '-' : '';
  const absolute = Math.abs(micros);
  const dollars = Math.floor(absolute / 1_000_000);
  const fraction = String(absolute % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '');

  return `${sign}$${dollars}${fraction === '' ? '' : `.${fraction}`}`;
}

/** Whole micro-USD for `tokens` at `usdPerMillion`, rounded once. */
function micros(tokens: number, usdPerMillion: number): number {
  // tokens * (usd / 1e6) USD, in micro-USD: tokens * usd.
  return Math.round(tokens * usdPerMillion);
}

/**
 * The cost of one call.
 *
 * The split matters: a total alone cannot be priced when input and output
 * cost different amounts, so an event with only `totalTokens` is reported as
 * `UNKNOWN_TOKEN_SPLIT` rather than priced as if it were all input (which
 * would understate it) or all output (which would overstate it).
 *
 * A missing count is not zero: with no prompt or no completion count, the cost
 * is unavailable. A model the table does not list is `UNKNOWN_MODEL`, and no
 * price is guessed for it.
 */
export function costOfUsage(
  modelKey: string,
  usage: {
    readonly promptTokens?: number | null;
    readonly completionTokens?: number | null;
  },
): ModelCost | ModelCostUnavailable {
  const price = priceOf(modelKey);

  if (price === null) {
    return { available: false, reason: 'UNKNOWN_MODEL' };
  }

  const prompt = usage.promptTokens;
  const completion = usage.completionTokens;

  if (typeof prompt !== 'number' && typeof completion !== 'number') {
    return { available: false, reason: 'NO_USAGE' };
  }

  if (typeof prompt !== 'number' || typeof completion !== 'number') {
    return { available: false, reason: 'UNKNOWN_TOKEN_SPLIT' };
  }

  return {
    available: true,
    micros:
      micros(prompt, price.inputUsdPerMillion) +
      micros(completion, price.outputUsdPerMillion),
    currency: 'USD',
    tableVersion: PRICING_TABLE_VERSION,
    modelKey,
  };
}
