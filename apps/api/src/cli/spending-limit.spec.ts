import { describe, expect, it } from 'vitest';

import { spendingLimitLine } from '../agent/domain/spending-limit.js';
import { buildPrompt } from './agent-run.cli.js';
import { cliIdentity } from './cli-identity.js';

describe('spending limit told to the model', () => {
  it('uses the lowest cap, including zero', () => {
    expect(spendingLimitLine(undefined, [500000, 0, null])).toContain(
      'at most 0 VND',
    );
  });

  it('uses the individual amount', () => {
    expect(spendingLimitLine(150000, [])).toContain('at most 150000 VND');
  });

  it('says nothing when there is no cap', () => {
    expect(spendingLimitLine(undefined, [null, undefined])).toBeNull();
  });

  it('is part of the CLI prompt', () => {
    const request = {
      id: 't1',
      line: 1,
      asOf: '2026-12-14',
      dates: ['2026-12-21'],
      hours: { from: '13:00', to: '22:00' },
      startingPoint: 'p079',
      budget: {
        kind: 'group' as const,
        total: 1000000,
        members: [
          { id: 'm1', cap: 1000 },
          { id: 'm2', cap: 500000 },
        ],
      },
      interests: { m1: ['cafe'], m2: ['food'] },
    };

    expect(buildPrompt(request, cliIdentity(request))).toContain(
      'at most 1000 VND',
    );
  });
});
