/**
 * Tool-argument validation.
 *
 * Every argument a model supplies is untrusted input. It is validated against
 * a closed specification **before** any lookup runs, so an invalid argument
 * never reaches the database, the travel matrix or the weather file.
 *
 * The rules:
 *
 * - Unknown keys are rejected, never ignored. This is what stops a
 *   model-supplied `userId` or `groupId` from being silently accepted.
 * - Only the object's own properties are read, so a prototype key cannot
 *   satisfy a required argument.
 * - A required argument must be present and valid; `null` is not "absent".
 * - Strings must be non-empty after trimming.
 * - Integers must be safe integers inside their bounds.
 * - Enums must be one of the listed values.
 */

export type ArgumentSpec = Readonly<Record<string, ArgumentRule | undefined>>;

export type ArgumentRule =
  | { readonly kind: 'string'; readonly required: boolean }
  | {
      readonly kind: 'integer';
      readonly required: boolean;
      readonly min?: number;
      readonly max?: number;
    }
  | {
      readonly kind: 'enum';
      readonly required: boolean;
      readonly values: readonly string[];
    }
  /**
   * A structured list the model sends as JSON, never as a scalar.
   *
   * It is declared to the model as an array (`stops` in `compute_cost` and
   * `validate_plan`), because that is what the contract says the argument is:
   * `travel-eval/README.md` documents `stops` as "a list in the same format as
   * a plan" and `eval.mjs` scores a call with a JSON *string* as a wrong call.
   * The model's own arguments are then validated by the tool's parser, which
   * is the only place that knows their inner shape.
   */
  | {
      readonly kind: 'array';
      readonly required: boolean;
      readonly items: 'any';
    };

export type ParsedArguments =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ARGUMENTS';
      readonly message: string;
    };

const INVALID = 'INVALID_ARGUMENTS' as const;

function invalid(message: string): ParsedArguments {
  return { ok: false, code: INVALID, message };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateValue(
  name: string,
  value: unknown,
  rule: ArgumentRule,
): string | null {
  if (rule.kind === 'string') {
    if (typeof value !== 'string' || value.trim() === '') {
      return `"${name}" must be a non-empty string`;
    }

    return null;
  }

  if (rule.kind === 'array') {
    if (!Array.isArray(value)) {
      return `"${name}" must be a list`;
    }

    return null;
  }

  if (rule.kind === 'enum') {
    if (typeof value !== 'string' || !rule.values.includes(value)) {
      return `"${name}" must be one of ${rule.values.join(', ')}`;
    }

    return null;
  }

  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return `"${name}" must be a whole number`;
  }

  if (rule.min !== undefined && value < rule.min) {
    return `"${name}" must be at least ${rule.min}`;
  }

  if (rule.max !== undefined && value > rule.max) {
    return `"${name}" must be at most ${rule.max}`;
  }

  return null;
}

/**
 * Validates `raw` against `spec`.
 *
 * Returns the accepted arguments (a fresh object) or an `INVALID_ARGUMENTS`
 * error naming the first offending argument.
 */
export function parseToolArguments(
  raw: unknown,
  spec: ArgumentSpec,
): ParsedArguments {
  if (!isPlainObject(raw)) {
    return invalid('Arguments must be an object');
  }

  const value: Record<string, unknown> = {};

  for (const key of Object.keys(raw)) {
    if (
      !Object.prototype.hasOwnProperty.call(spec, key) ||
      spec[key] === undefined
    ) {
      return invalid(`Unknown argument "${key}"`);
    }
  }

  for (const [name, rule] of Object.entries(spec)) {
    if (!rule) {
      continue;
    }

    const has = Object.prototype.hasOwnProperty.call(raw, name);

    if (!has) {
      if (rule.required) {
        return invalid(`Missing required argument "${name}"`);
      }

      continue;
    }

    const problem = validateValue(name, raw[name], rule);

    if (problem !== null) {
      return invalid(problem);
    }

    value[name] = raw[name];
  }

  return { ok: true, value };
}
