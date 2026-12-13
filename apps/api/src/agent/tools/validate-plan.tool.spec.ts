import { describe, expect, it } from 'vitest';

import { validatePlanTool } from './validate-plan.tool.js';

const context = { userId: 'u1', groupId: 'g1' };

const stop = {
  date: '2026-12-14',
  place: 'p001',
  start: '09:00',
  end: '10:00',
  items: [{ item: 'p001-m1', qty: 1, for: ['u1'] }],
};

function tool(
  violations: Array<{ rule: string; message: string; stop?: number }> = [],
) {
  return validatePlanTool({
    validate: async () => ({
      passed: violations.length === 0,
      violations,
    }),
  });
}

describe('validate_plan', () => {
  it('VP-01: a valid plan passes with no violations', async () => {
    expect(await tool().run({ stops: [stop] }, context)).toEqual({
      ok: true,
      data: { passed: true, violations: [] },
    });
  });

  it('VP-02: violations are returned with the evaluator rule names', async () => {
    const result = await tool([
      { rule: 'CLOSED', message: 'closed at 09:00', stop: 0 },
      { rule: 'RAIN', message: 'rain 70%', stop: 0 },
    ]).run({ stops: [stop] }, context);

    expect(result.ok && result.data).toMatchObject({
      passed: false,
      violations: [
        { rule: 'CLOSED', stop: 0 },
        { rule: 'RAIN', stop: 0 },
      ],
    });
  });

  it('VP-03: a schema-invalid stop list is rejected before the validator runs', async () => {
    let called = 0;
    const t = validatePlanTool({
      validate: async () => {
        called += 1;

        return { passed: true, violations: [] };
      },
    });

    expect(t.parse({ stops: [{ ...stop, date: 'nope' }] })).toMatchObject({
      ok: false,
      code: 'SCHEMA',
    });
    expect(called).toBe(0);
  });

  it('VP-04: rejects a missing stops argument and identity keys', () => {
    const t = tool();

    expect(t.parse({})).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(t.parse({ stops: [stop], groupId: 'g2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('VP-05: a validator failure is a documented tool error, never a crash', async () => {
    const t = validatePlanTool({
      validate: async () => {
        throw new Error('validator down');
      },
    });

    expect(await t.run({ stops: [stop] }, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });
});

/**
 * D-6 (M3-R4 audit): a member-scoped violation keeps its `memberId`.
 *
 * `agent-tools-contract.md` §3.7 allows `memberId?` on a violation, and the
 * rules already attach it to `NO_ITEM`, `OVER_CAP` and `OVER_AMOUNT`
 * (`plan-rules.ts`). The tool's own `Violation` type and the composition
 * root's mapping both dropped it, so the model was told a member overspent
 * without being told which member — the one thing it needs to repair the plan.
 */
describe('validate_plan member-scoped violations (D-6)', () => {
  it('VP-06: a member-scoped violation carries its memberId', async () => {
    const t = validatePlanTool({
      validate: async () => ({
        passed: false,
        violations: [
          {
            rule: 'OVER_CAP',
            message: 'm1 spends 300000 VND, over the lowest cap 200000 VND',
            stop: 1,
            memberId: 'm1',
          },
        ],
      }),
    });

    const result = await t.run({ stops: [stop] }, context);

    expect(result.ok && result.data.violations).toEqual([
      {
        rule: 'OVER_CAP',
        message: 'm1 spends 300000 VND, over the lowest cap 200000 VND',
        stop: 1,
        memberId: 'm1',
      },
    ]);
  });

  it('VP-07: a whole-plan violation omits memberId rather than inventing one', async () => {
    const t = validatePlanTool({
      validate: async () => ({
        passed: false,
        violations: [
          {
            rule: 'OVER_TOTAL',
            message:
              'the group spends 900000 VND, over the group total 500000 VND',
          },
        ],
      }),
    });

    const result = await t.run({ stops: [stop] }, context);

    expect(result.ok && result.data.violations).toHaveLength(1);
    expect(result.ok && result.data.violations[0]).not.toHaveProperty(
      'memberId',
    );
    expect(result.ok && result.data.violations[0]).not.toHaveProperty('stop');
  });

  it('VP-08: OVER_AMOUNT keeps the request-scoped alias, not a raw user id', async () => {
    const t = validatePlanTool({
      validate: async () => ({
        passed: false,
        violations: [
          {
            rule: 'OVER_AMOUNT',
            message:
              'member me spends 500000 VND, over the individual amount 300000 VND',
            memberId: 'me',
          },
        ],
      }),
    });

    const result = await t.run({ stops: [stop] }, context);

    expect(result.ok && result.data.violations[0]).toMatchObject({
      rule: 'OVER_AMOUNT',
      memberId: 'me',
    });
  });
});
