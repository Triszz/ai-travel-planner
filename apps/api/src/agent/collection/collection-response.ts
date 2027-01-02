/**
 * C3-2 dedicated collection response parser and validator.
 *
 * Source: `CANDIDATE-WORKFLOW-C3-IMPLEMENTATION-PLAN.md` §§A3–A8, B1–B9;
 * `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md` §7;
 * `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md` §3.3.
 *
 * Parsing (JSON extraction + schema shape) is separated from semantic
 * validation (eligibility, grounding, coverage, candidate count). Nothing is
 * coerced, clamped, padded, truncated or silently defaulted.
 *
 * Open product decisions are NOT resolved here:
 * - A7/A8: 8–12 candidate count is enforced fail-closed by the frozen contract
 *   boundary; no shortfall fallback or server-side capping is invented.
 * - D-C1-2: reasoning is validated as a bounded non-empty string without a
 *   newly invented exact maximum length or a brittle punctuation heuristic.
 */
import { isEligiblePlace } from '../../places/domain/place-eligibility.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import {
  buildCollectionProvenance,
  ProvenanceError,
  type PlaceEvidence,
  type ToolEvidenceSource,
} from './provenance.js';

export const COLLECTION_MIN_CANDIDATES = 8;
export const COLLECTION_MAX_CANDIDATES = 12;
export const COLLECTION_MIN_SCORE = 0;
export const COLLECTION_MAX_SCORE = 10;

/**
 * Conservative lexical bound for reasoning when no exact product-approved
 * maximum exists. This is NOT the D-C1-2 recommended 240-character gate;
 * it only rejects runaway or non-sentence model output.
 */
export const REASONING_MAX_LENGTH = 2_000;

export const COLLECTION_ERROR_CODES = {
  PARSE_FAILED: 'PARSE_FAILED',
  SCHEMA_INVALID: 'SCHEMA_INVALID',
  DUPLICATE_KEY: 'DUPLICATE_KEY',
  SCORE_INVALID: 'SCORE_INVALID',
  REASONING_INVALID: 'REASONING_INVALID',
  COVERAGE_MISMATCH: 'COVERAGE_MISMATCH',
  DUPLICATE_PLACE_ID: 'DUPLICATE_PLACE_ID',
  UNGROUNDED_PLACE_ID: 'UNGROUNDED_PLACE_ID',
  INELIGIBLE_PLACE: 'INELIGIBLE_PLACE',
  TOO_FEW_CANDIDATES: 'TOO_FEW_CANDIDATES',
  TOO_MANY_CANDIDATES: 'TOO_MANY_CANDIDATES',
  SCHEDULE_FORBIDDEN: 'SCHEDULE_FORBIDDEN',
  DISALLOWED_TOOL_CALL: 'DISALLOWED_TOOL_CALL',
  PROVENANCE_REJECTED: 'PROVENANCE_REJECTED',
  UNSUPPORTED_EVIDENCE_REFERENCE: 'UNSUPPORTED_EVIDENCE_REFERENCE',
} as const;

export type CollectionErrorCode =
  (typeof COLLECTION_ERROR_CODES)[keyof typeof COLLECTION_ERROR_CODES];

export type CollectionErrorPhase = 'parse' | 'semantic';

export class CollectionResponseError extends Error {
  constructor(
    readonly code: CollectionErrorCode,
    readonly phase: CollectionErrorPhase,
    message: string,
    readonly details?: readonly string[],
  ) {
    super(message);
    this.name = 'CollectionResponseError';
  }
}

export interface CollectionCandidate {
  readonly placeId: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly reasoning: Readonly<Record<string, string>>;
}

export interface ValidatedCollectionResponse {
  readonly candidates: readonly CollectionCandidate[];
  readonly provenance: ReadonlyMap<string, PlaceEvidence>;
  /** Frozen at generation time for later confirmation/save audit. */
  readonly eligibilityByPlace: ReadonlyMap<string, boolean>;
}

export interface CollectionValidationResult {
  readonly violations: readonly string[];
  readonly code: CollectionErrorCode | null;
  /** Set only when validation succeeded; the typed collection output. */
  readonly result?: Record<string, unknown>;
}

export interface ParseCollectionOptions {
  readonly activeAliases: readonly string[];
}

export interface ValidateCollectionOptions extends ParseCollectionOptions {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly toolResults: readonly ToolEvidenceSource[];
  readonly forbiddenToolCalls?: readonly string[];
  /** Authoritative place lookup, used with the existing `isEligiblePlace`. */
  readonly findPlace: (placeId: string) => Promise<PlaceWithMenu | null>;
}

const FORBIDDEN_SCHEDULE_KEYS = [
  'days',
  'stops',
  'startAt',
  'endAt',
  'selectedItems',
  'schedule',
  'plan',
] as const;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)\S+/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/**
 * Owner-approved conservative money contract (T-PB-F4-C3-2F3).
 *
 * Only a non-negative integer VND amount followed by `VND` is a supported
 * claim. Comma grouping must be canonical (`,ddd` groups); plain digits are
 * allowed. A single ASCII space between the amount and `VND` is required.
 */
const CANONICAL_VND_EXPRESSION =
  /(?<![.,\d\u00a0\u200b-\u200f\u2060\ufeff])(?<amount>0|[1-9]\d{0,2}(?:,\d{3})*|[1-9]\d*) (?<currency>VND)(?![\p{L}\p{N}\u00a0\u200b-\u200f\u2060\ufeff])/giu;

/**
 * Any digit adjacent to a currency-like marker, used only for fail-closed detection.
 *
 * No `g` flag: `.test()` must be stateless so a previous mismatch cannot leave
 * a non-zero `lastIndex` that lets the next validation skip an unsupported marker.
 */
const UNSUPPORTED_MONEY_PATTERN =
  /\d[\d.,\s\u00a0\u200b\u200c\u200d\ufeff]*(?:vnd|\u0111\u1ed3\u006e\u0067|dong|\u0111|\u20ab|d|k)(?![\p{L}\p{N}])|(?:vnd|\u0111\u1ed3\u006e\u0067|dong|\u0111|\u20ab|d|k)(?![\p{L}\p{N}])[\s\u00a0\u200b\u200c\u200d\ufeff]*\d/iu;

/** Approximation or tilde immediately before a monetary amount. */
const APPROXIMATION_PREFIX =
  /(?:[~\u2248]|(?:\b(?:about|around|roughly|approximately|nearly|almost)\b))\s*$/iu;

type MoneyRole = 'ticket' | 'menu' | 'cap';

interface GroundedMoneyFact {
  readonly amount: number;
  readonly role: MoneyRole;
  /** Present when the evidence identifies the specific menu item. */
  readonly itemId?: string;
}

interface MoneyClaim {
  readonly amount: number;
  readonly role: MoneyRole;
  /** Present when the claim identifies a specific menu item. */
  readonly itemId?: string;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Parses a canonical integer token with validated grouping, never substrings or floats. */
function parseCanonicalInteger(token: string): number | null {
  const grouped = /^\d{1,3}(?:,\d{3})+$/.test(token);
  const plain = /^\d+$/.test(token);

  if (!grouped && !plain) return null;

  const value = Number(token.replace(/,/g, ''));
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Extracts the owner-approved typed monetary allowlist from one place's own
 * provenance facts. No other numeric leaf can ground a money claim.
 */
function extractMoneyFacts(
  facts: Record<string, unknown> | undefined,
): readonly GroundedMoneyFact[] {
  if (facts === undefined) return [];

  const result: GroundedMoneyFact[] = [];

  if (isNonNegativeSafeInteger(facts.ticketPriceVnd)) {
    result.push({ amount: facts.ticketPriceVnd, role: 'ticket' });
  }

  for (const field of ['spendingCapVnd', 'effectiveCapVnd'] as const) {
    if (isNonNegativeSafeInteger(facts[field])) {
      result.push({ amount: facts[field], role: 'cap' });
    }
  }

  const menuItems = facts.menuItems;

  if (Array.isArray(menuItems)) {
    for (const item of menuItems) {
      if (!isPlainObject(item) || !isNonNegativeSafeInteger(item.priceVnd)) {
        continue;
      }

      const hasItemId =
        typeof item.itemId === 'string' && item.itemId.trim().length > 0;
      result.push({
        amount: item.priceVnd,
        role: 'menu',
        ...(hasItemId ? { itemId: item.itemId as string } : {}),
      });
    }
  }

  return Object.freeze(result);
}

/**
 * Deterministic role attribution from the short clause surrounding one amount.
 *
 * Only unambiguous local clauses are accepted; aggregation and ambiguous role
 * phrasing fail closed.
 */
function classifyClaimRole(
  clause: string,
): { role: MoneyRole; itemId?: string } | null {
  const phrase = clause.trim().toLowerCase();

  if (
    /\b(?:total trip|trip total|total cost|total price|combined|altogether|in total|sum|grand total|overall cost|spent in total)\b/.test(
      phrase,
    ) ||
    /\b(?:plus|added to|sum of|combined with)\b\s*\d/.test(phrase) ||
    /\d\s*(?:\+|plus)\s*\d/.test(phrase)
  ) {
    return null;
  }

  const itemMatch = /\b(?:item|menu item|dish)\s+([a-z0-9_-]+)\b/.exec(phrase);
  const quotedItem = /["']([^"']+)["']/.exec(phrase);
  const itemId = itemMatch?.[1] ?? quotedItem?.[1];

  const ticketRole = /\b(?:ticket|entry|entrance|admission)\b/.test(phrase);
  const menuRole =
    /\b(?:menu|drink|dish|food|item|coffee|tea|meal|snack|beverage|dessert)\b/.test(
      phrase,
    );
  const capRole =
    /\b(?:spending cap|cap|budget cap|effective cap|limit)\b/.test(phrase);

  // Reject when multiple distinct roles appear in the same clause.
  const roleCount = Number(ticketRole) + Number(menuRole) + Number(capRole);
  if (roleCount !== 1) return null;

  if (ticketRole) return itemId === undefined ? { role: 'ticket' } : null;
  if (capRole) return itemId === undefined ? { role: 'cap' } : null;
  return { role: 'menu', ...(itemId === undefined ? {} : { itemId }) };
}

/**
 * Finds every canonical monetary expression in one clause and verifies that
 * no unsupported or malformed currency-looking text is present.
 */
function parseClauseClaims(
  clause: string,
): readonly { amount: number; index: number }[] | null {
  const claims: { amount: number; index: number }[] = [];
  const pattern = new RegExp(CANONICAL_VND_EXPRESSION.source, 'giu');

  for (const match of clause.matchAll(pattern)) {
    if (match.groups === undefined) return null;
    if (APPROXIMATION_PREFIX.test(clause.slice(0, match.index))) return null;

    const amount = parseCanonicalInteger(match.groups.amount);
    if (amount === null) return null;

    claims.push({ amount, index: match.index ?? 0 });
  }

  // Remove every validated canonical expression, then fail closed if any
  // unsupported currency indicator or malformed numeric separator remains.
  // `UNSUPPORTED_MONEY_PATTERN` is intentionally stateless (no `g` flag).
  const residual = clause.replace(
    new RegExp(CANONICAL_VND_EXPRESSION.source, 'giu'),
    ' ',
  );

  if (UNSUPPORTED_MONEY_PATTERN.test(residual)) return null;
  if (/\bvnd\b/iu.test(residual)) return null;

  return claims;
}

/**
 * Finds every monetary claim in a reasoning statement and either parses each
 * as an exact canonical VND amount with a deterministic role, or returns null
 * so the caller fails closed.
 */
function parseMoneyClaims(statement: string): readonly MoneyClaim[] | null {
  const claims: MoneyClaim[] = [];
  const separators = /[.;!?]|(?:\b(?:and|plus|with|while|but|also|then)\b)/giu;

  // Partition the statement into short clauses so each amount is attributed
  // only to its own local role phrase, not to a keyword elsewhere in the text.
  const clauses: string[] = [];
  let clauseStart = 0;

  for (const separator of statement.matchAll(separators)) {
    const at = separator.index ?? 0;
    clauses.push(statement.slice(clauseStart, at));
    clauseStart = at + separator[0].length;
  }
  clauses.push(statement.slice(clauseStart));

  const parsedClauses = clauses.map((clause) => parseClauseClaims(clause));
  if (parsedClauses.some((parsed) => parsed === null)) return null;

  const totalAmounts = parsedClauses.reduce(
    (sum, parsed) => sum + (parsed?.length ?? 0),
    0,
  );

  // A lone amount mentioned with multiple distinct roles in the same sentence
  // cannot be attributed: splitting on conjunctions can otherwise discard one
  // role phrase and let the surviving role ground the amount (e.g.
  // "Ticket and menu: 45000 VND"). The sentence-level check is applied only to
  // amount-bearing clauses, so unrelated prose cannot trigger it.
  if (totalAmounts === 1) {
    const canonical = new RegExp(CANONICAL_VND_EXPRESSION.source, 'iu');
    for (const sentence of statement.split(/[.;!?]+/u)) {
      if (canonical.test(sentence) && classifyClaimRole(sentence) === null)
        return null;
    }
  }

  for (const [index, clause] of clauses.entries()) {
    const parsed = parsedClauses[index];
    if (parsed === null || parsed.length === 0) continue;

    const role = classifyClaimRole(clause);
    if (role === null) return null;

    for (const { amount } of parsed) {
      claims.push({ amount, ...role });
    }
  }

  if (/\bvnd\b/iu.test(statement) && claims.length === 0) return null;

  return claims;
}
function validateMoneyClaims(
  statement: string,
  facts: readonly GroundedMoneyFact[],
): boolean {
  const claims = parseMoneyClaims(statement);

  if (claims === null) return false;

  // One amount with contradictory role attributions in the same statement
  // cannot be grounded: one role's evidence must not authorize another role's
  // claim on the same number (e.g. "Ticket price is 45000 VND and 45000 VND
  // is the menu price").
  const rolesByAmount = new Map<number, Set<MoneyRole>>();
  for (const claim of claims) {
    const roles = rolesByAmount.get(claim.amount) ?? new Set<MoneyRole>();
    roles.add(claim.role);
    rolesByAmount.set(claim.amount, roles);
  }
  for (const roles of rolesByAmount.values()) {
    if (roles.size > 1) return false;
  }

  for (const claim of claims) {
    const matches = facts.filter((fact) => {
      if (fact.role !== claim.role || fact.amount !== claim.amount)
        return false;

      // An unspecified menu-price claim may be grounded by any priced item;
      // when the claim names an item id, exact item identity is required.
      if (
        claim.role === 'menu' &&
        claim.itemId !== undefined &&
        fact.itemId !== undefined
      ) {
        return fact.itemId === claim.itemId;
      }

      return true;
    });

    if (matches.length === 0) return false;
  }

  return true;
}

/** Reads a single JSON object, tolerating a surrounding code fence. */
function extractJsonObject(content: string): unknown {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();

  try {
    return parseJsonStrict(trimmed);
  } catch (err) {
    if (err instanceof CollectionResponseError) {
      throw err;
    }

    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');

    if (start === -1 || end <= start) {
      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.PARSE_FAILED,
        'parse',
        'The collection response is not a JSON object.',
      );
    }

    try {
      return parseJsonStrict(trimmed.slice(start, end + 1));
    } catch (inner) {
      if (inner instanceof CollectionResponseError) {
        throw inner;
      }

      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.PARSE_FAILED,
        'parse',
        'The collection response could not be parsed as strict JSON.',
      );
    }
  }
}

/**
 * Strict duplicate-key JSON parser.
 *
 * `JSON.parse` collapses duplicate keys before any reviver sees them, so the
 * raw text is scanned for duplicate keys in object literals first. Strings,
 * escapes and nested objects are respected by a single linear pass.
 */
function parseJsonStrict(text: string): unknown {
  const duplicates = findDuplicateKeys(text);

  if (duplicates.length > 0) {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.DUPLICATE_KEY,
      'parse',
      `Duplicate JSON object key: ${duplicates[0]}`,
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
      'Malformed JSON.',
    );
  }
}

function findDuplicateKeys(text: string): string[] {
  const duplicates: string[] = [];
  const stack: Set<string>[] = [];
  let i = 0;

  const skipWhitespace = () => {
    while (i < text.length && /\s/.test(text[i])) i += 1;
  };

  /**
   * Reads one raw JSON string token including its surrounding quotes.
   *
   * Returning the exact token lets callers decode it once with `JSON.parse`,
   * matching `JSON.parse`'s own key interpretation (Unicode escapes, escaped
   * quotes, escaped backslashes and surrogate pairs) instead of treating the
   * raw escape spelling as the key identity.
   */
  const readStringToken = (): string => {
    const start = i;
    i += 1; // opening quote
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return text.slice(start, i);
      }
      i += 1;
    }
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
      'Unterminated JSON string.',
    );
  };

  const readValue = () => {
    skipWhitespace();
    if (i >= text.length) return;

    const ch = text[i];
    if (ch === '"') {
      readStringToken();
      return;
    }
    if (ch === '{') {
      i += 1;
      const seen = new Set<string>();
      stack.push(seen);
      skipWhitespace();
      if (text[i] === '}') {
        i += 1;
        stack.pop();
        return;
      }
      for (;;) {
        skipWhitespace();
        if (text[i] !== '"') {
          throw new CollectionResponseError(
            COLLECTION_ERROR_CODES.PARSE_FAILED,
            'parse',
            'Expected object key.',
          );
        }
        const keyToken = readStringToken();
        const decoded = JSON.parse(keyToken) as string;
        if (seen.has(decoded)) duplicates.push(decoded);
        seen.add(decoded);
        skipWhitespace();
        if (text[i] !== ':') {
          throw new CollectionResponseError(
            COLLECTION_ERROR_CODES.PARSE_FAILED,
            'parse',
            'Expected colon after object key.',
          );
        }
        i += 1;
        readValue();
        skipWhitespace();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === '}') {
          i += 1;
          stack.pop();
          return;
        }
        throw new CollectionResponseError(
          COLLECTION_ERROR_CODES.PARSE_FAILED,
          'parse',
          'Expected comma or closing brace.',
        );
      }
    }
    if (ch === '[') {
      i += 1;
      skipWhitespace();
      if (text[i] === ']') {
        i += 1;
        return;
      }
      for (;;) {
        readValue();
        skipWhitespace();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === ']') {
          i += 1;
          return;
        }
        throw new CollectionResponseError(
          COLLECTION_ERROR_CODES.PARSE_FAILED,
          'parse',
          'Expected comma or closing bracket.',
        );
      }
    }
    while (i < text.length && !/[,\]}\s]/.test(text[i])) i += 1;
  };

  readValue();
  skipWhitespace();
  if (i !== text.length) {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
      'Trailing characters after JSON value.',
    );
  }

  void stack;
  return duplicates;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function error(
  code: CollectionErrorCode,
  message: string,
  details?: readonly string[],
): never {
  throw new CollectionResponseError(
    code,
    'semantic',
    message,
    details === undefined ? undefined : Object.freeze([...details]),
  );
}

/**
 * Parses model output into the strongly typed collection representation.
 *
 * Rejects parse errors (`PARSE_FAILED`, `DUPLICATE_KEY`, `SCHEMA_INVALID`) and
 * model-proposed schedule fields (`SCHEDULE_FORBIDDEN`) without consulting any
 * tool evidence. Score/reasoning bounds and coverage are validated here too,
 * so a repair prompt can name the exact violation.
 */
export function parseCollectionResponse(
  content: string,
  options: ParseCollectionOptions,
): readonly CollectionCandidate[] {
  let parsed: unknown;

  try {
    parsed = extractJsonObject(content);
  } catch (err) {
    if (err instanceof CollectionResponseError) {
      throw err;
    }

    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
      'The collection response could not be parsed.',
    );
  }

  if (!isPlainObject(parsed)) {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.SCHEMA_INVALID,
      'parse',
      'The collection response must be a JSON object with a "candidates" array.',
    );
  }

  const forbidden = FORBIDDEN_SCHEDULE_KEYS.filter((key) => key in parsed);

  if (forbidden.length > 0) {
    error(
      COLLECTION_ERROR_CODES.SCHEDULE_FORBIDDEN,
      'Schedule fields are forbidden before Confirmation 1.',
      forbidden,
    );
  }

  const allowedRootKeys = new Set(['candidates']);
  const extraKeys = Object.keys(parsed).filter(
    (key) => !allowedRootKeys.has(key),
  );

  if (extraKeys.length > 0) {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.SCHEMA_INVALID,
      'parse',
      `Unexpected field(s) in collection response: ${extraKeys.sort().join(', ')}`,
    );
  }

  if (!Array.isArray(parsed.candidates)) {
    throw new CollectionResponseError(
      COLLECTION_ERROR_CODES.SCHEMA_INVALID,
      'parse',
      '"candidates" must be an array.',
    );
  }

  const activeAliases = [...new Set(options.activeAliases)].sort();
  const expectedAliasKey = activeAliases.join(',');
  const seenPlaceIds = new Set<string>();
  const candidates: CollectionCandidate[] = [];

  for (const [index, raw] of parsed.candidates.entries()) {
    if (!isPlainObject(raw)) {
      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.SCHEMA_INVALID,
        'parse',
        `Candidate ${index} must be an object.`,
      );
    }

    const keys = Object.keys(raw).sort();

    if (
      keys.length !== 3 ||
      keys[0] !== 'placeId' ||
      keys[1] !== 'reasoning' ||
      keys[2] !== 'scores'
    ) {
      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.SCHEMA_INVALID,
        'parse',
        `Candidate ${index} must have exactly placeId, scores and reasoning.`,
      );
    }

    if (typeof raw.placeId !== 'string' || raw.placeId.length === 0) {
      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.SCHEMA_INVALID,
        'parse',
        `Candidate ${index}.placeId must be a non-empty string.`,
      );
    }

    if (seenPlaceIds.has(raw.placeId)) {
      error(
        COLLECTION_ERROR_CODES.DUPLICATE_PLACE_ID,
        `Duplicate placeId in collection response: ${raw.placeId}`,
      );
    }
    seenPlaceIds.add(raw.placeId);

    if (!isPlainObject(raw.scores) || !isPlainObject(raw.reasoning)) {
      throw new CollectionResponseError(
        COLLECTION_ERROR_CODES.SCHEMA_INVALID,
        'parse',
        `Candidate ${index}.scores and reasoning must be objects.`,
      );
    }

    for (const [key, value] of Object.entries(raw.scores)) {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < COLLECTION_MIN_SCORE ||
        value > COLLECTION_MAX_SCORE
      ) {
        error(
          COLLECTION_ERROR_CODES.SCORE_INVALID,
          `Candidate ${index}.scores.${key} must be an integer 0..10; no clamping or substitution is applied.`,
        );
      }
    }

    for (const [key, value] of Object.entries(raw.reasoning)) {
      if (typeof value !== 'string') {
        error(
          COLLECTION_ERROR_CODES.REASONING_INVALID,
          `Candidate ${index}.reasoning.${key} must be a string.`,
        );
      }

      const trimmed = value.trim();

      if (
        trimmed.length === 0 ||
        trimmed.length > REASONING_MAX_LENGTH ||
        CONTROL_CHAR_PATTERN.test(value)
      ) {
        error(
          COLLECTION_ERROR_CODES.REASONING_INVALID,
          `Candidate ${index}.reasoning.${key} must be a bounded non-empty string without control characters.`,
        );
      }
    }

    const scoreKeys = Object.keys(raw.scores).sort().join(',');
    const reasoningKeys = Object.keys(raw.reasoning).sort().join(',');

    if (scoreKeys !== expectedAliasKey || reasoningKeys !== expectedAliasKey) {
      error(
        COLLECTION_ERROR_CODES.COVERAGE_MISMATCH,
        `Candidate ${index} must have exactly one score and reasoning for each active participant alias (${expectedAliasKey}).`,
      );
    }

    const scores: Record<string, number> = {};
    const reasoning: Record<string, string> = {};

    for (const alias of activeAliases) {
      scores[alias] = raw.scores[alias] as number;
      reasoning[alias] = raw.reasoning[alias] as string;
    }

    candidates.push(
      Object.freeze({
        placeId: raw.placeId,
        scores: Object.freeze(scores),
        reasoning: Object.freeze(reasoning),
      }),
    );
  }

  if (candidates.length > COLLECTION_MAX_CANDIDATES) {
    error(
      COLLECTION_ERROR_CODES.TOO_MANY_CANDIDATES,
      `Collection response contains ${candidates.length} candidates; the frozen shortlist bound is ${COLLECTION_MIN_CANDIDATES}..${COLLECTION_MAX_CANDIDATES}.`,
    );
  }

  return Object.freeze(candidates);
}

/**
 * Semantic validation: tool-grounded place ids, eligibility, provenance,
 * lexical contradiction checks and fail-closed candidate count.
 */
export async function validateCollectionResponse(
  content: string,
  options: ValidateCollectionOptions,
): Promise<ValidatedCollectionResponse> {
  const candidates = parseCollectionResponse(content, options);

  if (
    options.forbiddenToolCalls !== undefined &&
    options.forbiddenToolCalls.length > 0
  ) {
    error(
      COLLECTION_ERROR_CODES.DISALLOWED_TOOL_CALL,
      'Collection response requested a disallowed tool.',
      options.forbiddenToolCalls,
    );
  }

  if (candidates.length < COLLECTION_MIN_CANDIDATES) {
    error(
      COLLECTION_ERROR_CODES.TOO_FEW_CANDIDATES,
      `Only ${candidates.length} eligible grounded candidates; fail-closed because fewer than ${COLLECTION_MIN_CANDIDATES} is an unresolved product decision (A7).`,
    );
  }

  let provenance: Map<string, PlaceEvidence>;

  try {
    provenance = buildCollectionProvenance({
      logicalRunId: options.logicalRunId,
      stage: options.stage,
      attempt: options.attempt,
      toolResults: options.toolResults,
      placeIds: candidates.map((candidate) => candidate.placeId),
    });
  } catch (err) {
    if (err instanceof ProvenanceError) {
      error(
        err.code === 'EVIDENCE_SCOPE_MISMATCH'
          ? COLLECTION_ERROR_CODES.PROVENANCE_REJECTED
          : COLLECTION_ERROR_CODES.UNSUPPORTED_EVIDENCE_REFERENCE,
        err.message,
      );
    }

    throw err;
  }

  const eligibilityByPlace = new Map<string, boolean>();
  const moneyFactsByPlace = new Map<string, readonly GroundedMoneyFact[]>();

  for (const candidate of candidates) {
    const placeId = candidate.placeId;
    const evidence = provenance.get(placeId);
    let place: PlaceWithMenu | null;

    try {
      place = await options.findPlace(placeId);
    } catch {
      place = null;
    }

    const eligible = place !== null && isEligiblePlace(place, place.menuItems);
    eligibilityByPlace.set(placeId, eligible);

    if (!eligible) {
      error(
        COLLECTION_ERROR_CODES.INELIGIBLE_PLACE,
        `Place "${placeId}" is not an eligible checked place.`,
      );
    }

    // Typed monetary allowlist from this place's own provenance only.
    moneyFactsByPlace.set(placeId, extractMoneyFacts(evidence?.facts));

    for (const [alias, statement] of Object.entries(candidate.reasoning)) {
      if (EMAIL_PATTERN.test(statement) || URL_PATTERN.test(statement)) {
        error(
          COLLECTION_ERROR_CODES.REASONING_INVALID,
          `Candidate ${placeId}.reasoning.${alias} contains an email or URL.`,
        );
      }

      if (
        !validateMoneyClaims(statement, moneyFactsByPlace.get(placeId) ?? [])
      ) {
        error(
          COLLECTION_ERROR_CODES.REASONING_INVALID,
          `Candidate ${placeId}.reasoning.${alias} states an unsupported or ungrounded monetary claim.`,
        );
      }
    }
  }

  return Object.freeze({
    candidates,
    provenance: Object.freeze(provenance),
    eligibilityByPlace: Object.freeze(eligibilityByPlace),
  });
}
