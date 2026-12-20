/**
 * The interest vocabulary a member may choose from.
 *
 * It is exactly the set the place dataset uses (`data/places.json`), so a
 * member's interests are comparable with a place's: the agent matches them
 * directly, and a value outside this list would match nothing. Kept as one
 * list, shared by the API validator, the agent and the web form.
 */
export const INTEREST_VOCABULARY = [
  'architecture',
  'art',
  'cafe',
  'culture',
  'entertainment',
  'family',
  'food',
  'history',
  'local_life',
  'music',
  'nature',
  'nightlife',
  'photography',
  'religion',
  'shopping',
  'street_food',
  'view',
] as const;

export type Interest = (typeof INTEREST_VOCABULARY)[number];

/**
 * The upper bound on one member's interests.
 *
 * Seventeen values exist, so the cap is about intent, not storage: a list this
 * long stops describing preferences and starts describing everything, which
 * makes the agent's ranking meaningless.
 */
export const MAX_INTERESTS = 8;
