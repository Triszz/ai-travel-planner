/**
 * The request-context data errors of the agent's tool boundary.
 *
 * A tool evaluates a plan against **the request's own context**: its budget,
 * its hours window, its forecast. When the stored request cannot answer a
 * question the rules need, the answer is a data error, not an invented value
 * (D-5, R-7). The contract names that outcome `NO_DATA`.
 *
 * This lives in the domain layer, not in the composition root, so both the
 * composition (which raises it) and the tool (which maps it to `NO_DATA`) can
 * depend on one definition without importing each other.
 */

/**
 * A request whose stored context cannot support the rule being asked about.
 *
 * Raised rather than defaulted: `validate_plan` maps it to the contract's
 * `NO_DATA`, and the loop reports it as a warning, so a run never reports a
 * plan as validated against a budget or a forecast that was never known.
 */
export class IncompleteRequestContextError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'IncompleteRequestContextError';
  }
}
