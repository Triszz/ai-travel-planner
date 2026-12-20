/**
 * The redaction boundary of the telemetry stream.
 *
 * Telemetry is written to disk and read by people and by later dashboards, so
 * it is treated as an untrusted output channel: a value reaches it only if the
 * event's own specification names the field **and** the value passes the check
 * for that field's kind.
 *
 * The rules:
 *
 * - An **allowlist**, never a blocklist: a field that the event specification
 *   does not name is dropped, whatever it is called. A nested object, an array
 *   or an error is not an attribute value, so it is dropped too: nothing is
 *   ever serialised wholesale.
 * - Only primitives survive: a string must match the field's format (an
 *   identifier, a known enum value, a known rule code) and must not contain a
 *   credential or an email address.
 * - An error is reduced to its name and code. Its message is never read,
 *   because a provider message can echo a key, a URL or a user's data.
 *
 * A name blocklist ("password", "token", ...) is not the mechanism: it is only
 * one of the shapes the final scan looks for, as a last line of defence.
 */

/** What an attribute may be once it has passed the boundary. */
export type SafeAttributeValue = string | number | boolean | null;

/** The attributes of one event: allowlisted keys, primitive values only. */
export type SafeAttributes = Readonly<Record<string, SafeAttributeValue>>;

/** The kinds an attribute may declare in an event specification. */
export type AttributeKind =
  | { readonly kind: 'identifier' }
  | { readonly kind: 'integer' }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  /** A bounded list of known codes, joined by `,` (empty string means none). */
  | { readonly kind: 'codes'; readonly values: readonly string[] };

/** One event's attribute allowlist: only these keys, only these kinds. */
export type AttributeSpec = Readonly<Record<string, AttributeKind>>;

/** A conservative identifier: ids, model names and tool names only. */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/**
 * Shapes that must never appear in telemetry, whatever field carries them.
 *
 * This is defence in depth, not the mechanism: the allowlist above is what
 * keeps data out. These patterns catch a mistake in a format check (for
 * example a provider that puts a key inside a model id).
 */
const SENSITIVE_SHAPES: readonly RegExp[] = [
  // A Google API key.
  /AIza[0-9A-Za-z_-]{10,}/,
  // A bearer credential.
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  // A JSON Web Token (header.payload[.signature]).
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  // An email address.
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  // Credential words, in any case, anywhere in a value.
  /\bpassword\b/i,
  /\brefresh[_-]?token\b/i,
  /\baccess[_-]?token\b/i,
  /\bapi[_-]?key\b/i,
  /\bauthorization\b/i,
];

/** Whether a string carries a credential, an email or a secret-like word. */
export function containsSensitiveShape(text: string): boolean {
  return SENSITIVE_SHAPES.some((pattern) => pattern.test(text));
}

/** One value, checked against the kind its field declared. */
function sanitizeValue(
  kind: AttributeKind,
  value: unknown,
): SafeAttributeValue | undefined {
  if (kind.kind === 'boolean') {
    return typeof value === 'boolean' ? value : undefined;
  }

  if (kind.kind === 'integer') {
    return typeof value === 'number' && Number.isSafeInteger(value)
      ? value
      : undefined;
  }

  if (kind.kind === 'enum') {
    return typeof value === 'string' && kind.values.includes(value)
      ? value
      : undefined;
  }

  if (kind.kind === 'codes') {
    if (typeof value !== 'string') {
      return undefined;
    }

    if (value === '') {
      return '';
    }

    const tokens = value.split(',');

    // Bounded, and every token must be a known code: an unknown token is not
    // echoed, so a rule code can never carry model text.
    if (
      tokens.length > 32 ||
      tokens.some((token) => !kind.values.includes(token))
    ) {
      return undefined;
    }

    return [...new Set(tokens)].sort().join(',');
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  if (!IDENTIFIER.test(value) || containsSensitiveShape(value)) {
    return undefined;
  }

  return value;
}

/**
 * Filters raw attributes through an event's allowlist.
 *
 * Never throws and never guesses: a field that is absent, of the wrong kind or
 * unsafe is simply not in the result.
 */
export function sanitizeAttributes(
  spec: AttributeSpec,
  raw: Readonly<Record<string, unknown>> | undefined,
): SafeAttributes {
  const safe: Record<string, SafeAttributeValue> = {};

  if (raw === undefined) {
    return safe;
  }

  for (const key of Object.keys(spec)) {
    const kind = spec[key];

    if (kind === undefined) {
      continue;
    }

    // Only the object's own properties: a prototype key is not an attribute.
    if (!Object.prototype.hasOwnProperty.call(raw, key)) {
      continue;
    }

    const value = sanitizeValue(kind, raw[key]);

    if (value !== undefined) {
      safe[key] = value;
    }
  }

  return Object.freeze(safe);
}

/** An error as telemetry may see it: a name and a code, never a message. */
export interface SafeError {
  readonly errorName: string;
  readonly errorCode: string | null;
}

/** Error names that may be written verbatim; anything else is `Error`. */
const SAFE_ERROR_NAMES: readonly string[] = [
  'Error',
  'TypeError',
  'RangeError',
  'InvalidScheduleError',
  'IncompleteRequestContextError',
  'ToolRegistryError',
  'MissingGeminiApiKeyError',
];

/**
 * Reduces any thrown value to a name and a code.
 *
 * The message, the stack and every other property are ignored: they are where
 * a secret or a user's data would be.
 */
export function safeError(error: unknown): SafeError {
  const name =
    typeof error === 'object' && error !== null
      ? (error as { name?: unknown }).name
      : undefined;

  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;

  return Object.freeze({
    errorName:
      typeof name === 'string' && SAFE_ERROR_NAMES.includes(name)
        ? name
        : 'Error',
    errorCode:
      typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(code)
        ? code
        : null,
  });
}
