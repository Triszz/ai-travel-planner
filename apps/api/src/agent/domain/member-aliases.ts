/**
 * Participant alias resolution (contract §2.2).
 *
 * A **participant alias** names a member inside one authenticated
 * `PlanningRequest`. The backend builds the alias→user mapping when the request
 * starts; the model only ever sees aliases, never a raw user id.
 *
 * This is the **one** implementation of that mapping. `get_profile`,
 * `compute_cost` and `validate_plan` all derive their aliases from it, so the
 * three tools cannot disagree about who `m1` is, or about which members are
 * eligible to be named at all.
 *
 * Rules, straight from the contract:
 *
 * - `me` is always the authenticated caller. It is defined by the session and
 *   is never taken from an argument.
 * - The other **active** members of the caller's group become `m1`, `m2`, …
 *   in a stable order (ascending user id), with the caller's own `me` slot
 *   excluded so no member is reachable under two names.
 * - An inactive member has no alias at all, so naming one is `NOT_AUTHORIZED`
 *   rather than a silent skip: unknown spending must never be invisible.
 * - A user id is never a key, so a model cannot name a raw id.
 */

/** The alias→user mapping of one request. */
export type ParticipantAliases = ReadonlyMap<string, string>;

/** The part of a stored member the alias mapping needs. */
export interface AliasMember {
  readonly userId: string;
  readonly status: string;
}

/** The alias of the authenticated caller. */
export const CALLER_ALIAS = 'me';

/**
 * Builds the alias map of one request from its membership.
 *
 * `members` is the caller's group membership (empty for an individual
 * request), so an individual request maps `me` alone.
 */
export function buildParticipantAliases(
  callerUserId: string,
  members: readonly AliasMember[],
): ParticipantAliases {
  const aliases = new Map<string, string>([[CALLER_ALIAS, callerUserId]]);

  const others = members
    .filter(
      (member) => member.status === 'active' && member.userId !== callerUserId,
    )
    .map((member) => member.userId)
    .sort();

  others.forEach((userId, index) => {
    aliases.set(`m${index + 1}`, userId);
  });

  return aliases;
}

/**
 * Resolves one model-supplied `for` entry to a user id.
 *
 * Returns `null` for an unknown alias, a foreign alias, an inactive member or a
 * raw user id: all four are `NOT_AUTHORIZED` at the tool boundary, and all four
 * fail closed rather than dropping the member.
 */
export function resolveParticipantAlias(
  aliases: ParticipantAliases,
  alias: string,
): string | null {
  if (alias === CALLER_ALIAS) {
    return aliases.get(CALLER_ALIAS) ?? null;
  }

  return aliases.get(alias) ?? null;
}
