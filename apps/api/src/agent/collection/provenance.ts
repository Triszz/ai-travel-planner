/**
 * C3-2 tool-evidence provenance builder.
 *
 * Source: `CANDIDATE-WORKFLOW-C3-IMPLEMENTATION-PLAN.md` §§A4–A5, B4–B6.
 *
 * Evidence is constructed exclusively from actual, successful tool results
 * observed in the current stage and logical run. The model can never supply
 * an evidence id, a place fact or a cross-run reference.
 */
import { createHash } from 'node:crypto';

/** Restricted evidence source names: the collection tools only. */
export const EVIDENCE_TOOLS = {
  SEARCH_PLACES: 'search_places',
  GET_MENU: 'get_menu',
  GET_PROFILE: 'get_profile',
  GET_WEATHER: 'get_weather',
} as const;

export type EvidenceToolName =
  (typeof EVIDENCE_TOOLS)[keyof typeof EVIDENCE_TOOLS];

export const EVIDENCE_FIELDS = {
  PLACE_TYPE: 'type',
  DISTRICT: 'district',
  SETTING: 'setting',
  PRICE_LEVEL: 'priceLevel',
  TICKET_PRICE_VND: 'ticketPriceVnd',
  OPEN: 'open',
  INTERESTS: 'interests',
  VISITED_PLACE_IDS: 'visitedPlaceIds',
  SPENDING_CAP_VND: 'spendingCapVnd',
  EFFECTIVE_CAP_VND: 'effectiveCapVnd',
  RAIN: 'rain',
  HOLIDAY: 'holiday',
  MENU_ITEMS: 'menuItems',
} as const;

export type EvidenceFieldName =
  (typeof EVIDENCE_FIELDS)[keyof typeof EVIDENCE_FIELDS];

export interface ToolEvidenceSource {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly tool: EvidenceToolName;
  /** Identifier of the real tool dispatch that produced `data`. */
  readonly callId: string;
  /** The exact successful `ToolResult.data` of that dispatch. */
  readonly data: unknown;
}

export interface ToolEvidenceReference {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly tool: EvidenceToolName;
  readonly callId: string;
  /** Deterministic SHA-256 of the canonical tool result data. */
  readonly fingerprint: string;
  /** Fields actually observed in this tool result. */
  readonly fields: readonly EvidenceFieldName[];
}

export interface PlaceEvidence {
  readonly placeId: string;
  readonly references: readonly ToolEvidenceReference[];
  /** Canonical, tool-derived facts used for grounding checks. */
  readonly facts: Record<string, unknown>;
  /** Deterministic digest of the whole evidence envelope. */
  readonly hash: string;
}

export interface ProvenanceInput {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly toolResults: readonly ToolEvidenceSource[];
  /** Candidate place ids to build provenance for. */
  readonly placeIds: readonly string[];
}

export class ProvenanceError extends Error {
  constructor(
    readonly code:
      | 'UNSUPPORTED_EVIDENCE_REFERENCE'
      | 'EVIDENCE_SCOPE_MISMATCH'
      | 'UNSUPPORTED_TOOL_RESULT'
      | 'EMPTY_EVIDENCE',
    message: string,
  ) {
    super(message);
    this.name = 'ProvenanceError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

export function evidenceFingerprint(data: unknown): string {
  return createHash('sha256').update(canonical(data)).digest('hex');
}

function referenceOf(
  source: ToolEvidenceSource,
  fields: readonly EvidenceFieldName[],
): ToolEvidenceReference {
  return Object.freeze({
    logicalRunId: source.logicalRunId,
    stage: source.stage,
    attempt: source.attempt,
    tool: source.tool,
    callId: source.callId,
    fingerprint: evidenceFingerprint(source.data),
    fields: Object.freeze([...fields]),
  });
}

function placeSummaryFields(
  value: Record<string, unknown>,
): EvidenceFieldName[] {
  const fields: EvidenceFieldName[] = [];
  const observed: readonly [string, EvidenceFieldName][] = [
    ['type', EVIDENCE_FIELDS.PLACE_TYPE],
    ['district', EVIDENCE_FIELDS.DISTRICT],
    ['setting', EVIDENCE_FIELDS.SETTING],
    ['priceLevel', EVIDENCE_FIELDS.PRICE_LEVEL],
    ['ticketPriceVnd', EVIDENCE_FIELDS.TICKET_PRICE_VND],
    ['open', EVIDENCE_FIELDS.OPEN],
  ];

  for (const [key, field] of observed) {
    if (value[key] !== undefined) {
      fields.push(field);
    }
  }

  return fields.sort();
}

function mergeFacts(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  const existing = target[key];

  if (existing === undefined) {
    target[key] = value;
    return;
  }

  if (JSON.stringify(existing) === JSON.stringify(value)) {
    return;
  }

  throw new ProvenanceError(
    'UNSUPPORTED_TOOL_RESULT',
    `Conflicting tool evidence for field "${key}".`,
  );
}

/**
 * Builds deterministic provenance for the requested place ids.
 *
 * Throws `ProvenanceError('EVIDENCE_SCOPE_MISMATCH')` when any supplied tool
 * result belongs to a different logical run, stage or attempt, and
 * `ProvenanceError('UNSUPPORTED_EVIDENCE_REFERENCE')` when a requested place
 * has no `search_places` evidence from this collection attempt.
 */
export function buildCollectionProvenance(
  input: ProvenanceInput,
): Map<string, PlaceEvidence> {
  if (input.toolResults.length === 0) {
    throw new ProvenanceError(
      'EMPTY_EVIDENCE',
      'No tool results were observed for this collection attempt.',
    );
  }

  for (const source of input.toolResults) {
    if (
      source.logicalRunId !== input.logicalRunId ||
      source.stage !== input.stage ||
      source.attempt !== input.attempt
    ) {
      throw new ProvenanceError(
        'EVIDENCE_SCOPE_MISMATCH',
        'Tool evidence does not belong to this logical run, stage and attempt.',
      );
    }
  }

  const referencesByPlace = new Map<
    string,
    { references: ToolEvidenceReference[]; facts: Record<string, unknown> }
  >();

  // Process sources in a deterministic tool order with search_places first so
  // place facts exist before tool-specific evidence is attached. Replaying or
  // reordering identical observations produces identical provenance.
  const toolRank: Record<EvidenceToolName, number> = {
    [EVIDENCE_TOOLS.SEARCH_PLACES]: 0,
    [EVIDENCE_TOOLS.GET_PROFILE]: 1,
    [EVIDENCE_TOOLS.GET_MENU]: 2,
    [EVIDENCE_TOOLS.GET_WEATHER]: 3,
  };
  const orderedSources = [...input.toolResults].sort((a, b) => {
    const rank = toolRank[a.tool] - toolRank[b.tool];
    if (rank !== 0) return rank;
    const left = canonical({ callId: a.callId, data: a.data });
    const right = canonical({ callId: b.callId, data: b.data });
    return left < right ? -1 : left > right ? 1 : 0;
  });

  for (const source of orderedSources) {
    if (!isRecord(source.data)) {
      throw new ProvenanceError(
        'UNSUPPORTED_TOOL_RESULT',
        `Tool result of "${source.tool}" is not a structured object.`,
      );
    }

    if (source.tool === EVIDENCE_TOOLS.SEARCH_PLACES) {
      if (!Array.isArray(source.data.items)) {
        throw new ProvenanceError(
          'UNSUPPORTED_TOOL_RESULT',
          'search_places result has no items array.',
        );
      }

      for (const item of source.data.items) {
        if (!isRecord(item) || typeof item.id !== 'string') {
          throw new ProvenanceError(
            'UNSUPPORTED_TOOL_RESULT',
            'search_places returned an item without a string id.',
          );
        }

        const entry = referencesByPlace.get(item.id) ?? {
          references: [],
          facts: {},
        };
        const { id: _ignored, ...summary } = item;

        for (const [key, value] of Object.entries(summary)) {
          mergeFacts(entry.facts, key, value);
        }
        entry.references.push(referenceOf(source, placeSummaryFields(summary)));
        referencesByPlace.set(item.id, entry);
      }
      continue;
    }

    if (source.tool === EVIDENCE_TOOLS.GET_MENU) {
      if (
        typeof source.data.placeId !== 'string' ||
        !Array.isArray(source.data.items)
      ) {
        throw new ProvenanceError(
          'UNSUPPORTED_TOOL_RESULT',
          'get_menu result has no placeId or items array.',
        );
      }

      const entry = referencesByPlace.get(source.data.placeId);

      if (entry !== undefined) {
        entry.references.push(
          referenceOf(source, [EVIDENCE_FIELDS.MENU_ITEMS]),
        );
        mergeFacts(entry.facts, EVIDENCE_FIELDS.MENU_ITEMS, source.data.items);
      }
      continue;
    }

    if (source.tool === EVIDENCE_TOOLS.GET_PROFILE) {
      const fields: EvidenceFieldName[] = [];
      const observed: readonly [string, EvidenceFieldName][] = [
        ['interests', EVIDENCE_FIELDS.INTERESTS],
        ['visitedPlaceIds', EVIDENCE_FIELDS.VISITED_PLACE_IDS],
        ['spendingCapVnd', EVIDENCE_FIELDS.SPENDING_CAP_VND],
        ['effectiveCapVnd', EVIDENCE_FIELDS.EFFECTIVE_CAP_VND],
      ];

      for (const [key, field] of observed) {
        if (source.data[key] !== undefined) {
          fields.push(field);
        }
      }

      const visited = source.data.visitedPlaceIds;

      if (Array.isArray(visited)) {
        for (const placeId of visited) {
          const entry = referencesByPlace.get(placeId as string);

          if (entry !== undefined) {
            entry.references.push(referenceOf(source, fields));
            for (const [key, field] of observed) {
              if (source.data[key] !== undefined) {
                mergeFacts(entry.facts, field, source.data[key]);
              }
            }
          }
        }
      }
      continue;
    }

    if (source.tool === EVIDENCE_TOOLS.GET_WEATHER) {
      const fields: EvidenceFieldName[] = [];

      if (
        source.data.rain !== undefined ||
        source.data.rainPercent !== undefined
      ) {
        fields.push(EVIDENCE_FIELDS.RAIN);
      }
      if (source.data.holiday !== undefined) {
        fields.push(EVIDENCE_FIELDS.HOLIDAY);
      }

      for (const [, entry] of referencesByPlace) {
        entry.references.push(referenceOf(source, fields));
        for (const field of fields) {
          mergeFacts(
            entry.facts,
            field,
            field === EVIDENCE_FIELDS.RAIN
              ? (source.data.rain ?? source.data.rainPercent)
              : source.data.holiday,
          );
        }
      }
    }
  }

  const result = new Map<string, PlaceEvidence>();

  for (const placeId of input.placeIds) {
    const entry = referencesByPlace.get(placeId);

    if (entry === undefined || entry.references.length === 0) {
      throw new ProvenanceError(
        'UNSUPPORTED_EVIDENCE_REFERENCE',
        `Place "${placeId}" has no supporting search_places evidence in this collection attempt.`,
      );
    }

    // Deduplicate identical references and order deterministically so source
    // observation order never changes the evidence fingerprint.
    const seen = new Set<string>();
    const uniqueReferences: ToolEvidenceReference[] = [];

    for (const ref of entry.references) {
      const key = canonical(ref);

      if (!seen.has(key)) {
        seen.add(key);
        uniqueReferences.push(ref);
      }
    }

    uniqueReferences.sort((a, b) => {
      const left = canonical(a);
      const right = canonical(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });

    const hash = evidenceFingerprint({
      placeId,
      references: uniqueReferences,
      facts: Object.fromEntries(
        Object.entries(entry.facts).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      ),
    });

    result.set(
      placeId,
      Object.freeze({
        placeId,
        references: Object.freeze(uniqueReferences),
        facts: Object.freeze({ ...entry.facts }),
        hash,
      }),
    );
  }

  return result;
}
