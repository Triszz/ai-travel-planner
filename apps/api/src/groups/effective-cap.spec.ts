import { describe, expect, it } from 'vitest';

import type { StoredMember } from './group.js';
import { effectiveCapVnd } from './effective-cap.js';

const joinedAt = new Date('2026-12-09T00:00:00.000Z');

function member(
  userId: string,
  spendingCapVnd: number | null,
  status: StoredMember['status'] = 'active',
): StoredMember {
  return { userId, role: 'member', status, spendingCapVnd, joinedAt };
}

/** Contract: groups-contract.md, invariant 5 and LEAVE-06. */
describe('effectiveCapVnd', () => {
  it('ECAP-01: is the lowest cap among the active members', () => {
    expect(
      effectiveCapVnd([member('a', 300_000), member('b', 200_000)]),
    ).toBe(200_000);
  });

  it('ECAP-02: ignores members with no cap', () => {
    expect(effectiveCapVnd([member('a', null), member('b', 500_000)])).toBe(
      500_000,
    );
  });

  it('ECAP-03: is null when nobody has set a cap', () => {
    expect(effectiveCapVnd([member('a', null), member('b', null)])).toBeNull();
  });

  it('ECAP-04: ignores inactive members, even with the lowest cap (LEAVE-06)', () => {
    expect(
      effectiveCapVnd([
        member('a', 300_000),
        member('b', 100_000, 'inactive'),
      ]),
    ).toBe(300_000);
  });

  it('ECAP-05: a cap of 0 is a real cap, not "no cap"', () => {
    expect(effectiveCapVnd([member('a', 0), member('b', 400_000)])).toBe(0);
  });

  it('ECAP-06: is null for a group with no active member', () => {
    expect(effectiveCapVnd([member('a', 100_000, 'inactive')])).toBeNull();
    expect(effectiveCapVnd([])).toBeNull();
  });
});
