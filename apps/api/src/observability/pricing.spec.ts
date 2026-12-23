import { describe, expect, it } from 'vitest';

import {
  costOfUsage,
  formatMicroUsd,
  MODEL_PRICES,
  PRICING_TABLE_VERSION,
  priceOf,
} from './pricing.js';

/**
 * P-01..P-n: the price table and the cost arithmetic.
 *
 * The cases that matter are the honest ones: an unlisted model, a missing
 * token split, and a missing count must all produce "unknown", never a
 * plausible-looking zero or a price borrowed from another model.
 */

const MODEL = 'gemini:gemini-3.5-flash-lite';

describe('pricing', () => {
  it('P-01: the table is versioned and keyed by provider and exact model id', () => {
    expect(PRICING_TABLE_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    const price = priceOf(MODEL);

    expect(price).toMatchObject({
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      basis: 'list-price',
    });
    // A source and a date, so the number can be checked later.
    expect(price?.sourceUrl).toContain('ai.google.dev');
    expect(price?.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Input and output are represented separately, because they differ.
    expect(price?.inputUsdPerMillion).not.toBe(price?.outputUsdPerMillion);
  });

  it('P-02: a family name or a prefix is not a price', () => {
    expect(priceOf('gemini')).toBeNull();
    expect(priceOf('gemini:gemini-3.5')).toBeNull();
    expect(priceOf('gemini:gemini-3.5-flash')).toBeNull();
    expect(priceOf('')).toBeNull();
  });

  it('P-03: input and output are charged at their own prices', () => {
    const input = costOfUsage(MODEL, {
      promptTokens: 1_000_000,
      completionTokens: 0,
    });
    const output = costOfUsage(MODEL, {
      promptTokens: 0,
      completionTokens: 1_000_000,
    });

    // $0.30 per 1M input, $2.50 per 1M output, in micro-USD.
    expect(input).toMatchObject({ available: true, micros: 300_000 });
    expect(output).toMatchObject({ available: true, micros: 2_500_000 });
  });

  it('P-04: a mixed call is the sum, rounded once per component', () => {
    const cost = costOfUsage(MODEL, {
      promptTokens: 1000,
      completionTokens: 200,
    });

    // 1000 * 0.30 = 300; 200 * 2.50 = 500.
    expect(cost).toMatchObject({ available: true, micros: 800 });
  });

  it('P-05: an unlisted model is unknown, never another model price', () => {
    expect(
      costOfUsage('gemini:gemini-experimental', { promptTokens: 10 }),
    ).toEqual({ available: false, reason: 'UNKNOWN_MODEL' });
  });

  it('P-06: no usage at all is unknown, not zero', () => {
    expect(costOfUsage(MODEL, {})).toEqual({
      available: false,
      reason: 'NO_USAGE',
    });
  });

  it('P-07: a total without the input/output split is unknown', () => {
    // Only one side is known: the two are priced differently, so the cost of
    // the call cannot be recovered from one of them.
    expect(costOfUsage(MODEL, { promptTokens: 1000 })).toEqual({
      available: false,
      reason: 'UNKNOWN_TOKEN_SPLIT',
    });
    expect(costOfUsage(MODEL, { completionTokens: 1000 })).toEqual({
      available: false,
      reason: 'UNKNOWN_TOKEN_SPLIT',
    });
  });

  it('P-08: zero tokens is a known cost of zero', () => {
    expect(
      costOfUsage(MODEL, { promptTokens: 0, completionTokens: 0 }),
    ).toMatchObject({ available: true, micros: 0 });
  });

  it('P-09: the same tokens always cost the same', () => {
    const call = () =>
      costOfUsage(MODEL, { promptTokens: 1234, completionTokens: 567 });

    expect(call()).toEqual(call());
  });

  it('P-10: a cost is formatted for display without losing the fraction', () => {
    expect(formatMicroUsd(0)).toBe('$0');
    expect(formatMicroUsd(800)).toBe('$0.0008');
    expect(formatMicroUsd(175_000)).toBe('$0.175');
    expect(formatMicroUsd(1_000_000)).toBe('$1');
    expect(formatMicroUsd(2_500_000)).toBe('$2.5');
  });

  it('P-11: every table entry is internally consistent', () => {
    for (const [key, price] of Object.entries(MODEL_PRICES)) {
      expect(key).toBe(`${price.provider}:${price.modelId}`);
      expect(price.inputUsdPerMillion).toBeGreaterThanOrEqual(0);
      expect(price.outputUsdPerMillion).toBeGreaterThanOrEqual(0);
      expect(price.basis).toBe('list-price');
    }
  });
});
