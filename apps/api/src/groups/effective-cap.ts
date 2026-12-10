import type { StoredMember } from './group.js';

/**
 * The cap the validator applies to every member: the lowest non-null
 * `spendingCapVnd` among the ACTIVE members (contract invariant 5).
 * `null` means nobody has set a cap. A cap of 0 is a real cap.
 */
export function effectiveCapVnd(members: StoredMember[]): number | null {
  let lowest: number | null = null;

  for (const member of members) {
    if (member.status !== 'active' || member.spendingCapVnd === null) {
      continue;
    }

    if (lowest === null || member.spendingCapVnd < lowest) {
      lowest = member.spendingCapVnd;
    }
  }

  return lowest;
}
