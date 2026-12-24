import { describe, expect, it } from 'vitest';

import {
  createSpendLedger,
  estimateCallMicros,
  reserveForModelCall,
  spendCapFromEnv,
  DEFAULT_CAP_USD,
} from './spend-cap.js';
import type { SpendCapConfig } from './spend-cap.js';
import { costOfUsage } from './pricing.js';

/**
 * C-01..C-n: the cap's policy and its arithmetic.
 *
 * The point of the ledger is that a cap is *enforced before* a call, so the
 * cases that matter are the refusals and the concurrency one, not the happy
 * path alone.
 */

const config = (overrides: Partial<SpendCapConfig> = {}): SpendCapConfig => ({
  capMicros: 1000,
  currency: 'USD',
  whenCostUnknown: 'refuse',
  source: 'test',
  ...overrides,
});

describe('spend cap', () => {
  it('C-01: a reservation under the cap is granted and counted', () => {
    const ledger = createSpendLedger(config());
    const result = ledger.reserve(400);

    expect(result.granted).toBe(true);
    expect(ledger.snapshot()).toMatchObject({
      spentMicros: 400,
      reservedMicros: 400,
      remainingMicros: 600,
      utilizationPercent: 40,
      capped: true,
    });
  });

  it('C-02: a reservation that would exceed the cap is refused', () => {
    const ledger = createSpendLedger(config());
    ledger.reserve(800);
    const refused = ledger.reserve(300);

    expect(refused.granted).toBe(false);
    expect(refused).toMatchObject({ reason: 'CAP_REACHED' });
    // A refusal reserves nothing.
    expect(ledger.snapshot().reservedMicros).toBe(800);
  });

  it('C-03: exactly reaching the cap is allowed, one micro past is not', () => {
    const ledger = createSpendLedger(config());

    expect(ledger.reserve(1000).granted).toBe(true);
    expect(ledger.reserve(1).granted).toBe(false);
  });

  it('C-04: two concurrent reservations cannot both take the last space', () => {
    const ledger = createSpendLedger(config());

    // Both are issued before either settles: the second sees the first's
    // reservation, which is what a "check, then call" design would miss.
    const first = ledger.reserve(700);
    const second = ledger.reserve(700);

    expect(first.granted).toBe(true);
    expect(second.granted).toBe(false);
  });

  it('C-05: settling with the real cost replaces the estimate', () => {
    const ledger = createSpendLedger(config());
    const reservation = ledger.reserve(500);

    if (!reservation.granted) {
      throw new Error('the reservation must be granted');
    }

    const actual = costOfUsage('gemini:gemini-3.5-flash-lite', {
      promptTokens: 1000,
      completionTokens: 200,
    });

    if (!actual.available) {
      throw new Error('the cost must be available');
    }

    ledger.settle(reservation.reservationId, actual);

    expect(ledger.snapshot()).toMatchObject({
      spentMicros: 800,
      reservedMicros: 0,
    });
  });

  it('C-06: a real cost above the estimate is counted in full', () => {
    const ledger = createSpendLedger(config({ capMicros: 1_000_000 }));
    const reservation = ledger.reserve(1);

    if (!reservation.granted) {
      throw new Error('the reservation must be granted');
    }

    ledger.settle(
      reservation.reservationId,
      costOfUsage('gemini:gemini-3.5-flash-lite', {
        promptTokens: 10_000,
        completionTokens: 10_000,
      }) as never,
    );

    // The guess was low; the ledger keeps the truth, so the next reservation
    // sees it.
    expect(ledger.snapshot().spentMicros).toBe(28_000);
  });

  it('C-07: settling with no cost releases the estimate and counts the gap', () => {
    const ledger = createSpendLedger(config());
    const reservation = ledger.reserve(500);

    if (!reservation.granted) {
      throw new Error('the reservation must be granted');
    }

    ledger.settle(reservation.reservationId, null);

    expect(ledger.snapshot()).toMatchObject({
      spentMicros: 0,
      reservedMicros: 0,
      unknownCostCalls: 1,
    });
  });

  it('C-08: an unknown cost is refused by default and allowed by policy', () => {
    const refusing = createSpendLedger(config());
    expect(refusing.reserveUnknown(100)).toMatchObject({
      granted: false,
      reason: 'COST_UNKNOWN',
    });

    const allowing = createSpendLedger(config({ whenCostUnknown: 'allow' }));
    expect(allowing.reserveUnknown(100).granted).toBe(true);
    expect(allowing.snapshot().policy).toBe('allow');
    // A refusal reserves nothing; an allowed one is counted like any other.
    expect(refusing.snapshot().reservedMicros).toBe(0);
    expect(allowing.snapshot().reservedMicros).toBe(100);
  });

  it('C-09: a no-cap ledger grants everything and reports 0%', () => {
    const ledger = createSpendLedger(config({ capMicros: 0 }));

    expect(ledger.reserve(10_000_000).granted).toBe(true);
    // With no cap there is nothing to enforce, so even an unknown price is
    // not refused: a refusal without a budget would break runs for no gain.
    expect(ledger.reserveUnknown(100).granted).toBe(true);
    expect(ledger.snapshot()).toMatchObject({
      capped: false,
      utilizationPercent: 0,
    });
  });

  it('C-10: utilization is capped at 100 for display even when spend overshoots', () => {
    const ledger = createSpendLedger(config({ capMicros: 1000 }));
    const reservation = ledger.reserve(1000);

    if (!reservation.granted) {
      throw new Error('the reservation must be granted');
    }

    ledger.settle(
      reservation.reservationId,
      costOfUsage('gemini:gemini-3.5-flash-lite', {
        promptTokens: 100_000,
        completionTokens: 100_000,
      }) as never,
    );

    expect(ledger.snapshot().spentMicros).toBeGreaterThan(1000);
    expect(ledger.snapshot().utilizationPercent).toBe(100);
    expect(ledger.snapshot().remainingMicros).toBe(0);
  });

  it('C-11: the environment sets the cap, and a bad value falls back', () => {
    expect(spendCapFromEnv({})).toMatchObject({
      capMicros: DEFAULT_CAP_USD * 1_000_000,
      whenCostUnknown: 'refuse',
    });
    expect(spendCapFromEnv({ MODEL_SPEND_CAP_USD: '0.25' })).toMatchObject({
      capMicros: 250_000,
      source: 'MODEL_SPEND_CAP_USD',
    });
    expect(
      spendCapFromEnv({ MODEL_SPEND_CAP_USD: 'not-a-number' }),
    ).toMatchObject({ capMicros: DEFAULT_CAP_USD * 1_000_000 });
    expect(
      spendCapFromEnv({ MODEL_SPEND_CAP_UNKNOWN_COST: 'allow' }),
    ).toMatchObject({ whenCostUnknown: 'allow' });
  });

  it('C-12: the estimate is pessimistic, pricing prompt and answer alike', () => {
    // 1000 tokens each way at list price: 300 + 2500 micros.
    expect(estimateCallMicros(1000)).toBe(2800);
    expect(estimateCallMicros(0)).toBe(0);
  });

  it('C-13: reserveForModelCall prices a listed model and refuses an unlisted one', () => {
    const ledger = createSpendLedger(config({ capMicros: 1_000_000 }));

    const known = reserveForModelCall(
      ledger,
      'gemini:gemini-3.5-flash-lite',
      1000,
    );
    expect(known.granted).toBe(true);

    // A model the table cannot price is not reserved for under `refuse`.
    const unknown = reserveForModelCall(ledger, 'gemini:unknown-model', 1000);
    expect(unknown).toMatchObject({ granted: false, reason: 'COST_UNKNOWN' });
  });

  it('C-14: a released reservation frees its space', () => {
    const ledger = createSpendLedger(config());
    const reservation = ledger.reserve(1000);

    if (!reservation.granted) {
      throw new Error('the reservation must be granted');
    }

    expect(ledger.reserve(1).granted).toBe(false);

    ledger.release(reservation.reservationId);

    expect(ledger.reserve(1000).granted).toBe(true);
  });

  it('C-15: DeepSeek Flash is priced and can reserve against the spend cap', () => {
    const ledger = createSpendLedger(config({ capMicros: 1_000_000 }));

    const reservation = reserveForModelCall(
      ledger,
      'deepseek:deepseek-flash',
      1000,
    );

    expect(reservation.granted).toBe(true);

    // 1000 estimated tokens each way:
    // input 300 micros + output 1200 micros.
    expect(estimateCallMicros(1000, 'deepseek:deepseek-flash')).toBe(1500);

    const actual = costOfUsage('deepseek:deepseek-flash', {
      promptTokens: 1000,
      completionTokens: 200,
    });

    expect(actual).toMatchObject({
      available: true,
      micros: 540,
      currency: 'USD',
      modelKey: 'deepseek:deepseek-flash',
    });
  });
});
