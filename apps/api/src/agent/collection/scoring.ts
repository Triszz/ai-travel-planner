/**
 * C3-2 deterministic scoring normalization and candidate ordering.
 *
 * Source: `CANDIDATE-WORKFLOW-C3-IMPLEMENTATION-PLAN.md` §§A4–A5, B9.
 *
 * The model proposes scores and reasoning; the backend performs no scoring
 * formula, no clamping and no substitution. This module preserves the
 * model-proposed values verbatim while assigning server-owned `ordinal` and
 * `candidateId` (when requested) from ascending `placeId` order.
 */
import type { NewCandidateItem } from '../../candidate-workflow/persistence.types.js';
import type { CollectionCandidate } from './collection-response.js';
import type { PlaceEvidence } from './provenance.js';

export interface CollectionCandidateRow {
  readonly candidateId: string;
  readonly ordinal: number;
  readonly placeId: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly reasoning: Readonly<Record<string, string>>;
  readonly provenance: Record<string, unknown>;
  readonly selection: true;
  readonly pinned: false;
}

/** Deterministic ascending `placeId` order: no model-order dependence. */
export function orderCandidates(
  candidates: readonly CollectionCandidate[],
): CollectionCandidate[] {
  return [...candidates].sort((left, right) =>
    left.placeId < right.placeId ? -1 : left.placeId > right.placeId ? 1 : 0,
  );
}

/**
 * Converts validated candidates into server-owned `CandidateItem` rows.
 *
 * `candidateId` is server-minted by the persistence layer when omitted;
 * supplying an explicit `mintCandidateId` makes fixture tests deterministic.
 */
export function toCandidateItems(input: {
  readonly shortlistId: string;
  readonly candidates: readonly CollectionCandidate[];
  readonly provenanceByPlace: ReadonlyMap<
    string,
    Pick<PlaceEvidence, 'references' | 'facts' | 'hash'>
  >;
  readonly mintCandidateId?: () => string;
}): NewCandidateItem[] {
  return orderCandidates(input.candidates).map((candidate, index) => {
    const provenance = input.provenanceByPlace.get(candidate.placeId);

    if (provenance === undefined) {
      throw new Error(
        `Missing tool-derived provenance for place "${candidate.placeId}".`,
      );
    }

    const row: NewCandidateItem = {
      ...(input.mintCandidateId === undefined
        ? {}
        : { candidateId: input.mintCandidateId() }),
      shortlistId: input.shortlistId,
      placeId: candidate.placeId,
      ordinal: index + 1,
      scores: { ...candidate.scores },
      reasoning: { ...candidate.reasoning },
      selection: true,
      pinned: false,
      provenance: {
        hash: provenance.hash,
        references: provenance.references,
        facts: provenance.facts,
      },
    };

    return row;
  });
}

export function assertNoModelScoreAuthority(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return;
  }

  const record = raw as Record<string, unknown>;

  if ('scores' in record || 'reasoning' in record) {
    throw new Error(
      'Backend scoring is authoritative for validation; no client-supplied scores or reasoning are accepted.',
    );
  }
}
