import { describe, expect, it } from 'vitest';

import {
  COLLECTION_RESPONSE_JSON,
  collectionModelResponses,
  collectionResponseJson,
} from './collection-model-fixture.js';

const EXPECTED_PLACE_IDS = [
  'p001',
  'p002',
  'p003',
  'p004',
  'p005',
  'p006',
  'p007',
  'p008',
];

function parse(content: string) {
  return JSON.parse(content) as {
    candidates: Array<{
      placeId: string;
      scores: Record<string, number>;
      reasoning: Record<string, string>;
    }>;
  };
}

function expectExactCoverage(
  content: string,
  activeAliases: readonly string[],
) {
  const expectedKey = [...activeAliases].sort().join(',');
  const { candidates } = parse(content);
  expect(candidates.map((candidate) => candidate.placeId)).toEqual(
    EXPECTED_PLACE_IDS,
  );

  for (const candidate of candidates) {
    expect(Object.keys(candidate.scores).sort().join(',')).toBe(expectedKey);
    expect(Object.keys(candidate.reasoning).sort().join(',')).toBe(expectedKey);
    expect(Object.keys(candidate.scores).sort()).toEqual(
      Object.keys(candidate.reasoning).sort(),
    );
    for (const alias of activeAliases) {
      expect(candidate.scores[alias]).toBe(8);
      expect(typeof candidate.reasoning[alias]).toBe('string');
      expect(candidate.reasoning[alias]!.trim().length).toBeGreaterThan(0);
      expect(
        Array.from(candidate.reasoning[alias]!, (character) =>
          character.charCodeAt(0),
        ).every((code) => code >= 32),
      ).toBe(true);
    }
  }
}

describe('collection-model-fixture participant-alias coverage', () => {
  it('defaults to exactly ["me"] and preserves the legacy exported response', () => {
    expect(COLLECTION_RESPONSE_JSON).toBe(collectionResponseJson());
    expectExactCoverage(COLLECTION_RESPONSE_JSON, ['me']);
    expectExactCoverage(collectionModelResponses()[1]!.content, ['me']);
  });

  it('supports two active aliases ["me", "m1"] for group planning tests', () => {
    const [searchCall, candidateReply] = collectionModelResponses(['me', 'm1']);
    expect(searchCall.kind).toBe('tool-calls');
    expect(searchCall.calls[0]!.name).toBe('search_places');
    expectExactCoverage(candidateReply.content, ['me', 'm1']);
  });

  it('supports more than two active aliases without hardcoding group size', () => {
    const aliases = ['me', 'm1', 'm2', 'm3'];
    expectExactCoverage(collectionResponseJson(aliases), aliases);
  });

  it('never emits missing or unexpected aliases', () => {
    const aliases = ['me', 'm1'];
    const { candidates } = parse(collectionResponseJson(aliases));
    for (const candidate of candidates) {
      expect(Object.keys(candidate.scores)).not.toContain('m2');
      expect(Object.keys(candidate.reasoning)).not.toContain('m2');
      expect(Object.keys(candidate.scores)).not.toContain('user-1');
    }
    expect(() => collectionResponseJson([])).not.toThrow();
    expectExactCoverage(collectionResponseJson([]), []);
  });

  it('keeps scores and reasoning alias coverage identical for every candidate', () => {
    const aliases = ['me', 'm1', 'm2'];
    const { candidates } = parse(collectionResponseJson(aliases));
    expect(candidates).toHaveLength(EXPECTED_PLACE_IDS.length);
    for (const candidate of candidates) {
      expect(candidate.scores).toEqual({
        me: 8,
        m1: 8,
        m2: 8,
      });
      expect(Object.keys(candidate.reasoning).sort()).toEqual(
        [...aliases].sort(),
      );
    }
  });
});
