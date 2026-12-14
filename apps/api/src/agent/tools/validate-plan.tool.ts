import type { PlanStop } from '../domain/plan-stop.js';
import {
  parseStopsArguments,
  STOPS_SHAPE_HINT,
} from '../domain/stops-arguments.js';
import { IncompleteRequestContextError } from '../domain/request-context.js';
import {
  defineTool,
  fail,
  ok,
  type ToolContext,
  type ToolResult,
} from './tool.js';

/**
 * `validate_plan`: the backend's plan check.
 *
 * The stop list is validated against the schema **before** any business rule
 * runs, and the rules themselves are the backend validator's, never the
 * model's judgement. Each violation carries the evaluator's stable rule name.
 */

const ARGUMENTS = {
  stops: { kind: 'array', required: true, items: 'any' },
} as const;

export interface Violation {
  readonly rule: string;
  readonly message: string;
  readonly stop?: number;
  /** Present only for member-scoped rules (NO_ITEM, OVER_CAP, OVER_AMOUNT). */
  readonly memberId?: string;
}

export interface ValidationData {
  readonly passed: boolean;
  readonly violations: readonly Violation[];
}

export interface PlanValidatorPort {
  validate(
    stops: readonly PlanStop[],
    context: ToolContext,
  ): Promise<{ passed: boolean; violations: Violation[] }>;
}

export function validatePlanTool(validator: PlanValidatorPort) {
  return defineTool({
    name: 'validate_plan',
    description: `Checks a plan against opening hours, travel time, rain, budget and caps, and returns the violations with their rule names. Always call it on a plan you believe is final. ${STOPS_SHAPE_HINT}`,
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      return parseStopsArguments(raw);
    },
    async execute(
      stops: readonly PlanStop[],
      context,
    ): Promise<ToolResult<ValidationData>> {
      try {
        const result = await validator.validate(stops, context);

        return ok({ passed: result.passed, violations: result.violations });
      } catch (error) {
        // R-7/D-5: an incomplete request is a data problem with a reason the
        // model can act on. Reporting the generic message instead would hide
        // which field or which weather hour is missing.
        if (error instanceof IncompleteRequestContextError) {
          return fail('NO_DATA', error.reason);
        }

        return fail('NO_DATA', 'The plan validator is not available.');
      }
    },
  });
}
