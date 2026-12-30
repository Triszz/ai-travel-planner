import { describe, expect, it } from 'vitest';

import {
  buildCollectionProvenance,
  ProvenanceError,
  evidenceFingerprint,
  EVIDENCE_FIELDS,
  type ToolEvidenceSource,
} from './provenance.js';

const base = {
  logicalRunId: 'run-1',
  stage: 'COLLECTION',
  attempt: 1,
} as const;

const searchResult = {
  items: [
    {
      id: 'p001',
      name: 'Cafe A',
      type: 'cafe',
      district: 'Quận 1',
      setting: 'indoor',
      priceLevel: 2,
      ticketPriceVnd: 0,
      open: true,
    },
    {
      id: 'p002',
      name: 'Museum B',
      type: 'museum',
      district: 'Quận 3',
      setting: 'indoor',
      priceLevel: 1,
      ticketPriceVnd: 30_000,
      open: false,
    },
  ],
  total: 2,
};

const sources: ToolEvidenceSource[] = [
  {
    ...base,
    tool: 'search_places',
    callId: 'call-1',
    data: searchResult,
  },
  {
    ...base,
    tool: 'get_menu',
    callId: 'call-2',
    data: {
      placeId: 'p001',
      items: [
        { itemId: 'p001-m1', name: 'Coffee', kind: 'drink', priceVnd: 45_000 },
      ],
    },
  },
];

describe('C3-2 tool-evidence provenance builder', () => {
  it('builds provenance only from actual tool results with correct association', () => {
    const map = buildCollectionProvenance({
      ...base,
      toolResults: sources,
      placeIds: ['p002', 'p001'],
    });

    expect([...map.keys()]).toEqual(['p002', 'p001']);
    expect(map.get('p001')?.facts.type).toBe('cafe');
    expect(map.get('p001')?.facts.ticketPriceVnd).toBe(0);
    expect(map.get('p001')?.facts.menuItems).toEqual(
      sources[1].data && (sources[1].data as any).items,
    );
    expect(map.get('p001')?.references.map((r) => r.tool)).toEqual([
      'search_places',
      'get_menu',
    ]);
    expect(map.get('p002')?.facts.district).toBe('Quận 3');
    expect(map.get('p002')?.references).toHaveLength(1);
    expect(map.get('p001')?.references[0].fingerprint).toBe(
      evidenceFingerprint(searchResult),
    );
    expect(map.get('p001')?.references[0].fields).toContain(
      EVIDENCE_FIELDS.OPEN,
    );
  });

  it('is deterministic for identical inputs', () => {
    const first = buildCollectionProvenance({
      ...base,
      toolResults: sources,
      placeIds: ['p001', 'p002'],
    });
    const second = buildCollectionProvenance({
      ...base,
      toolResults: [...sources].reverse(),
      placeIds: ['p001', 'p002'],
    });

    expect(evidenceFingerprint([...first.values()])).toBe(
      evidenceFingerprint([...second.values()]),
    );
  });

  it('rejects a fabricated place id with no supporting tool result', () => {
    expect(() =>
      buildCollectionProvenance({
        ...base,
        toolResults: sources,
        placeIds: ['p999'],
      }),
    ).toThrowError(ProvenanceError);

    try {
      buildCollectionProvenance({
        ...base,
        toolResults: sources,
        placeIds: ['p999'],
      });
    } catch (error) {
      expect((error as ProvenanceError).code).toBe(
        'UNSUPPORTED_EVIDENCE_REFERENCE',
      );
    }
  });

  it('rejects evidence from another logical run, stage or attempt', () => {
    for (const mismatch of [
      { logicalRunId: 'run-2' },
      { stage: 'SCHEDULE' as const },
      { attempt: 2 },
    ]) {
      expect(() =>
        buildCollectionProvenance({
          ...base,
          toolResults: [{ ...sources[0], ...mismatch }],
          placeIds: ['p001'],
        }),
      ).toThrowError(
        expect.objectContaining({ code: 'EVIDENCE_SCOPE_MISMATCH' }),
      );
    }
  });

  it('rejects conflicting evidence for the same field', () => {
    expect(() =>
      buildCollectionProvenance({
        ...base,
        toolResults: [
          sources[0],
          {
            ...sources[0],
            callId: 'call-conflict',
            data: {
              items: [
                { ...(searchResult.items[0] as any), ticketPriceVnd: 99_000 },
              ],
              total: 1,
            },
          },
        ],
        placeIds: ['p001'],
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_TOOL_RESULT' }),
    );
  });

  it('deduplicates identical replayed tool references without double-charging', () => {
    const once = buildCollectionProvenance({
      ...base,
      toolResults: sources,
      placeIds: ['p001'],
    });
    const replayed = buildCollectionProvenance({
      ...base,
      toolResults: [...sources, sources[0]],
      placeIds: ['p001'],
    });

    expect(replayed.get('p001')?.hash).toBe(once.get('p001')?.hash);
    expect(replayed.get('p001')?.references).toHaveLength(2);
  });
});
