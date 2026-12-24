export const PLAN_REPOSITORY = Symbol('PLAN_REPOSITORY');

export const PLAN_REVISION_REPOSITORY = Symbol('PLAN_REVISION_REPOSITORY');

export const PUBLICATION_REPOSITORY = Symbol('PUBLICATION_REPOSITORY');

export const GROUP_REPOSITORY = Symbol('GROUP_REPOSITORY');
export const GROUP_MEMBER_REPOSITORY = Symbol('GROUP_MEMBER_REPOSITORY');

/** The explicit editor grants of one draft. */
export const PLAN_EDITOR_REPOSITORY = Symbol('PLAN_EDITOR_REPOSITORY');

/** The server's record of the planning requests it minted. */
export const PLANNING_REQUEST_REPOSITORY = Symbol(
  'PLANNING_REQUEST_REPOSITORY',
);

export const BUDGET_DATA_PROVIDER = Symbol('BUDGET_DATA_PROVIDER');

/**
 * The trusted sources of the M6 rules (V1, V2, V3, V5).
 *
 * A token, not a concrete class, so the Save tests can seed the exact place,
 * route and rain data a case needs while Save still runs the real validator.
 */
export const PLAN_RULE_SOURCES = Symbol('PLAN_RULE_SOURCES');
