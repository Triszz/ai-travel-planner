import { describe, expect, it, vi } from 'vitest';

import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import {
  COLLECTION_ERROR_CODES,
  CollectionResponseError,
  parseCollectionResponse,
  validateCollectionResponse,
  type ValidatedCollectionResponse,
} from './collection-response.js';
import { toCandidateItems, orderCandidates } from './scoring.js';
import {
  buildCollectionProvenance,
  type ToolEvidenceSource,
} from './provenance.js';

const aliases = ['me', 'm1'];

function eligiblePlace(placeId: string): PlaceWithMenu {
  return {
    id: placeId,
    name: `Place ${placeId}`,
    nameEn: null,
    category: 'cafe',
    categoryVi: 'Cà phê',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.8,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'Fixture place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 20_000,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: {
      mon: [{ startMinute: 480, endMinute: 1200 }],
      tue: [{ startMinute: 480, endMinute: 1200 }],
      wed: [{ startMinute: 480, endMinute: 1200 }],
      thu: [{ startMinute: 480, endMinute: 1200 }],
      fri: [{ startMinute: 480, endMinute: 1200 }],
      sat: [{ startMinute: 480, endMinute: 1200 }],
      sun: [{ startMinute: 480, endMinute: 1200 }],
    },
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [
      {
        itemId: `${placeId}-m1`,
        placeId,
        name: 'Drink',
        kind: 'drink',
        priceVnd: 45_000,
      },
    ],
  };
}

const findPlace = async (placeId: string): Promise<PlaceWithMenu | null> =>
  eligiblePlace(placeId);

function responseBody(
  placeIds: readonly string[],
  reasoningOverride?: (placeId: string) => Record<string, string>,
): string {
  return JSON.stringify({
    candidates: placeIds.map((placeId) => ({
      placeId,
      scores: { me: 8, m1: 6 },
      reasoning: reasoningOverride?.(placeId) ?? {
        me: 'Indoor cafe with a 45000 VND ticket.',
        m1: 'Matches the interest in cafes and stays near the centre.',
      },
    })),
  });
}

const placeIds = [
  'p001',
  'p002',
  'p003',
  'p004',
  'p005',
  'p006',
  'p007',
  'p008',
  'p009',
  'p010',
  'p011',
  'p012',
] as const;

const toolResults: ToolEvidenceSource[] = [
  {
    logicalRunId: 'run-1',
    stage: 'COLLECTION',
    attempt: 1,
    tool: 'search_places',
    callId: 'call-search-1',
    data: {
      items: placeIds.map((id) => ({
        id,
        name: `Place ${id}`,
        type: 'cafe',
        district: 'Quận 1',
        setting: 'indoor',
        priceLevel: 2,
        ticketPriceVnd: 45_000,
        open: true,
      })),
      total: placeIds.length,
    },
  },
];

const validateOptions = {
  activeAliases: aliases,
  logicalRunId: 'run-1',
  stage: 'COLLECTION' as const,
  attempt: 1,
  toolResults,
  findPlace,
};

function expectError(
  fn: () => unknown,
  code: string,
  phase: 'parse' | 'semantic',
): CollectionResponseError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CollectionResponseError);
    const typed = error as CollectionResponseError;
    expect(typed.code).toBe(code);
    expect(typed.phase).toBe(phase);
    return typed;
  }
  throw new Error(`Expected CollectionResponseError ${code}`);
}

async function expectAsyncError(
  fn: () => Promise<unknown>,
  code: string,
  phase: 'parse' | 'semantic',
): Promise<CollectionResponseError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CollectionResponseError);
    const typed = error as CollectionResponseError;
    expect(typed.code).toBe(code);
    expect(typed.phase).toBe(phase);
    return typed;
  }
  throw new Error(`Expected CollectionResponseError ${code}`);
}

describe('C3-2 collection response parser and validator', () => {
  it('parses a valid collection response with exact active-member coverage', async () => {
    const result: ValidatedCollectionResponse =
      await validateCollectionResponse(
        `\`\`\`json\n${responseBody(placeIds)}\n\`\`\``,
        validateOptions,
      );

    expect(result.candidates).toHaveLength(12);
    expect(result.candidates[0].scores).toEqual({ me: 8, m1: 6 });
    expect(result.candidates[0].reasoning.me).toContain('45000 VND');
    expect(result.provenance.get('p001')?.references[0].tool).toBe(
      'search_places',
    );
    expect(result.eligibilityByPlace.get('p012')).toBe(true);
  });

  it('distinguishes parse errors from semantic validation errors', async () => {
    expectError(
      () => parseCollectionResponse('not json', { activeAliases: aliases }),
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
    );
    expectError(
      () =>
        parseCollectionResponse('{"candidates":{}}', {
          activeAliases: aliases,
        }),
      COLLECTION_ERROR_CODES.SCHEMA_INVALID,
      'parse',
    );
    await expectAsyncError(
      () =>
        validateCollectionResponse(
          responseBody(placeIds.slice(0, 7)),
          validateOptions,
        ),
      COLLECTION_ERROR_CODES.TOO_FEW_CANDIDATES,
      'semantic',
    );
  });

  it('rejects duplicate JSON keys rather than last-wins coercion', () => {
    const raw = `{"candidates":[{"placeId":"p001","scores":{"me":8,"me":9},"reasoning":{"me":"ok"}}]}`;
    expectError(
      () => parseCollectionResponse(raw, { activeAliases: aliases }),
      COLLECTION_ERROR_CODES.DUPLICATE_KEY,
      'parse',
    );
  });

  it('rejects Unicode-escaped equivalent duplicate keys in both orders', () => {
    const escaped = String.raw`"m1":6,"\u006d1":9`;
    const escapedFirst = String.raw`"\u006d1":9,"m1":6`;
    const escapedMe = String.raw`"me":8,"\u006de":9`;

    for (const scoreObject of [
      `{"me":8,${escaped}}`,
      `{"me":8,${escapedFirst}}`,
      `{${escapedMe},"m1":6}`,
    ]) {
      const raw = `{"candidates":[{"placeId":"p001","scores":${scoreObject},"reasoning":{"me":"ok","m1":"ok"}}]}`;
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.DUPLICATE_KEY,
        'parse',
      );
    }
  });

  it('decodes escaped property names using JSON string semantics', () => {
    // "\\u006d1" decodes to literal "\u006d1", which equals
    // "\u005c\u0075\u0030\u0030\u0036\u0064\u0031" after JSON decoding.
    const literalEscapeAlias = String.raw`"\\u006d1":6`;
    const equivalentUnicodeEscape = String.raw`"\u005c\u0075\u0030\u0030\u0036\u0064\u0031":9`;

    for (const scoreObject of [
      `{"me":8,${literalEscapeAlias},${equivalentUnicodeEscape}}`,
      `{${equivalentUnicodeEscape},"me":8,${literalEscapeAlias}}`,
    ]) {
      const raw = `{"candidates":[{"placeId":"p001","scores":${scoreObject},"reasoning":{"me":"ok","\\u006d1":"ok"}}]}`;
      expectError(
        () =>
          parseCollectionResponse(raw, { activeAliases: ['me', '\\u006d1'] }),
        COLLECTION_ERROR_CODES.DUPLICATE_KEY,
        'parse',
      );
    }

    // Escaped quote, escaped backslash and surrogate pair all decode to their
    // JSON.parse key identity before duplicate comparison.
    const quotedKey = String.raw`"a\"b\\c\ud83d\ude00":6`;
    const equivalentKey = String.raw`"a\u0022b\u005cc\ud83d\ude00":9`;
    const raw = `{"candidates":[{"placeId":"p001","scores":{"me":8,${quotedKey},${equivalentKey}},"reasoning":{"me":"ok"}}]}`;
    expectError(
      () =>
        parseCollectionResponse(raw, {
          activeAliases: ['me', 'a"b\\c😀'],
        }),
      COLLECTION_ERROR_CODES.DUPLICATE_KEY,
      'parse',
    );
  });

  it('rejects duplicate decoded keys nested in scores and reasoning', () => {
    const scoreDuplicate = `{"candidates":[{"placeId":"p001","scores":{"me":8,"\\u006de":9},"reasoning":{"me":"ok","m1":"ok"}}]}`;
    const reasoningDuplicate = `{"candidates":[{"placeId":"p001","scores":{"me":8,"m1":6},"reasoning":{"me":"first","\\u006de":"second"}}]}`;

    for (const raw of [scoreDuplicate, reasoningDuplicate]) {
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.DUPLICATE_KEY,
        'parse',
      );
    }
  });

  it('accepts distinct decoded keys including literal backslash-u spellings', () => {
    // In JSON, "\\\\u006d1" decodes to the six characters \u006d1, NOT "m1".
    const raw = `{"candidates":[{"placeId":"p001","scores":{"me":8,"\\\\u006d1":6},"reasoning":{"me":"ok","\\\\u006d1":"ok"}}]}`;
    const parsed = parseCollectionResponse(raw, {
      activeAliases: ['me', '\\u006d1'],
    });

    expect(parsed).toHaveLength(1);
    expect(parsed[0].scores).toEqual({ me: 8, '\\u006d1': 6 });
    expect(parsed[0].reasoning).toEqual({ me: 'ok', '\\u006d1': 'ok' });
  });

  it('still rejects malformed escape sequences and unterminated strings', () => {
    for (const raw of [
      '{"candidates":[{"placeId":"p001","scores":{"me":8,"\\u006":6},"reasoning":{"me":"ok"}}]}',
      '{"candidates":[{"placeId":"p001","scores":{"me":8,"me\\q":6},"reasoning":{"me":"ok"}}]}',
      '{"candidates":[{"placeId":"p001","scores":{"me":8,"a\\":"ok"}}]}',
    ]) {
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.PARSE_FAILED,
        'parse',
      );
    }
  });

  it('rejects missing required fields, wrong types and unsupported extra keys', () => {
    const cases = [
      '{}',
      '{"candidates":[{"placeId":"p001","scores":{"me":8}}]}',
      '{"candidates":[{"placeId":123,"scores":{"me":8},"reasoning":{"me":"ok"}}]}',
      '{"candidates":[],"extra":true}',
      '{"candidates":[{"placeId":"p001","scores":{"me":8},"reasoning":{"me":"ok"},"candidateId":"forged"}]}',
    ];

    for (const raw of cases) {
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.SCHEMA_INVALID,
        'parse',
      );
    }
  });

  it('rejects invalid enum-like score values, decimals, strings, null and out-of-range without clamping', () => {
    for (const rawValue of ['"8"', 'null', 'true', '-1', '11', '8.5']) {
      const raw = `{"candidates":[{"placeId":"p001","scores":{"me":8,"m1":${rawValue}},"reasoning":{"me":"ok","m1":"ok"}}]}`;
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.SCORE_INVALID,
        'semantic',
      );
    }

    expectError(
      () =>
        parseCollectionResponse(
          '{"candidates":[{"placeId":"p001","scores":{"me":8,"m1":NaN},"reasoning":{"me":"ok","m1":"ok"}}]}',
          { activeAliases: aliases },
        ),
      COLLECTION_ERROR_CODES.PARSE_FAILED,
      'parse',
    );

    const valid = parseCollectionResponse(responseBody(['p001']), {
      activeAliases: aliases,
    });
    expect(valid[0].scores.m1).toBe(6);
  });

  it('rejects malformed reasoning: wrong type, empty, control chars, email, URL or contradicting price', async () => {
    for (const reasoning of [
      123,
      null,
      '   ',
      'he\u0007llo',
      'contact me@x.com',
      'see https://x.com',
      'costs 999999 VND',
    ]) {
      const raw = responseBody(placeIds, () => ({
        me: reasoning as string,
        m1: 'ok',
      }));
      await expectAsyncError(
        () => validateCollectionResponse(raw, validateOptions),
        COLLECTION_ERROR_CODES.REASONING_INVALID,
        'semantic',
      );
    }
  });

  it('enforces exact active-member alias coverage with no silent extra or missing members', () => {
    const tooFew = JSON.stringify({
      candidates: [
        {
          placeId: 'p001',
          scores: { me: 8 },
          reasoning: { me: 'ok', m1: 'ok' },
        },
      ],
    });
    const tooMany = JSON.stringify({
      candidates: [
        {
          placeId: 'p001',
          scores: { me: 8, m1: 6, m2: 5 },
          reasoning: { me: 'ok', m1: 'ok', m2: 'ok' },
        },
      ],
    });
    const swapped = JSON.stringify({
      candidates: [
        {
          placeId: 'p001',
          scores: { me: 8, m1: 6 },
          reasoning: { me: 'ok', 'user-raw-id': 'ok' },
        },
      ],
    });

    for (const raw of [tooFew, tooMany, swapped]) {
      expectError(
        () => parseCollectionResponse(raw, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.COVERAGE_MISMATCH,
        'semantic',
      );
    }
  });

  it('rejects duplicate placeId entries and rejects schedule fields before Confirmation 1', () => {
    expectError(
      () =>
        parseCollectionResponse(responseBody(['p001', 'p001']), {
          activeAliases: aliases,
        }),
      COLLECTION_ERROR_CODES.DUPLICATE_PLACE_ID,
      'semantic',
    );

    const withSchedule = JSON.stringify({
      days: [{ date: '2026-12-14', stops: [] }],
      candidates: [],
    });
    expectError(
      () => parseCollectionResponse(withSchedule, { activeAliases: aliases }),
      COLLECTION_ERROR_CODES.SCHEDULE_FORBIDDEN,
      'semantic',
    );
  });

  it('rejects fabricated place ids, ineligible places and unsupported evidence references', async () => {
    const fabricated = JSON.stringify({
      candidates: [
        ...JSON.parse(responseBody(placeIds.slice(0, 8))).candidates,
        {
          placeId: 'p999',
          scores: { me: 8, m1: 6 },
          reasoning: { me: 'ok', m1: 'ok' },
        },
      ],
    });
    await expectAsyncError(
      () => validateCollectionResponse(fabricated, validateOptions),
      COLLECTION_ERROR_CODES.UNSUPPORTED_EVIDENCE_REFERENCE,
      'semantic',
    );

    await expectAsyncError(
      () =>
        validateCollectionResponse(responseBody(placeIds), {
          ...validateOptions,
          findPlace: async (id) => (id === 'p004' ? null : eligiblePlace(id)),
        }),
      COLLECTION_ERROR_CODES.INELIGIBLE_PLACE,
      'semantic',
    );

    await expectAsyncError(
      () =>
        validateCollectionResponse(responseBody(placeIds), {
          ...validateOptions,
          toolResults: [{ ...toolResults[0], logicalRunId: 'run-other' }],
        }),
      COLLECTION_ERROR_CODES.PROVENANCE_REJECTED,
      'semantic',
    );
  });

  it('enforces the frozen 8..12 bound fail-closed without padding or truncation', async () => {
    expectError(
      () =>
        parseCollectionResponse(responseBody([...placeIds, 'p013']), {
          activeAliases: aliases,
        }),
      COLLECTION_ERROR_CODES.TOO_MANY_CANDIDATES,
      'semantic',
    );
    await expectAsyncError(
      () =>
        validateCollectionResponse(
          responseBody(placeIds.slice(0, 7)),
          validateOptions,
        ),
      COLLECTION_ERROR_CODES.TOO_FEW_CANDIDATES,
      'semantic',
    );
  });

  it('marks disallowed tool calls in the response as a semantic violation', async () => {
    await expectAsyncError(
      () =>
        validateCollectionResponse(responseBody(placeIds), {
          ...validateOptions,
          forbiddenToolCalls: ['validate_plan'],
        }),
      COLLECTION_ERROR_CODES.DISALLOWED_TOOL_CALL,
      'semantic',
    );
  });

  it('converts validated candidates into deterministic server-owned rows', async () => {
    const ordered = placeIds.slice(0, 8).reverse();
    const validated = await validateCollectionResponse(
      responseBody(ordered),
      validateOptions,
    );

    const provenance = buildCollectionProvenance({
      ...validateOptions,
      placeIds: validated.candidates.map((c) => c.placeId),
    });

    const items = toCandidateItems({
      shortlistId: 'shortlist-1',
      candidates: validated.candidates,
      provenanceByPlace: provenance,
      mintCandidateId: (() => {
        let n = 0;
        return () => `server-uuid-${++n}`;
      })(),
    });

    expect(items.map((item) => item.placeId)).toEqual([
      'p001',
      'p002',
      'p003',
      'p004',
      'p005',
      'p006',
      'p007',
      'p008',
    ]);
    expect(items.map((item) => item.ordinal)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(items.map((item) => item.candidateId)).toEqual(
      items.map((_, index) => `server-uuid-${index + 1}`),
    );
    expect(items[0].scores).toEqual({ me: 8, m1: 6 });
    expect(items[0].selection).toBe(true);
    expect(items[0].pinned).toBe(false);
    expect((items[0].provenance as any).hash).toBe(
      provenance.get('p001')?.hash,
    );
    expect(orderCandidates(validated.candidates).map((c) => c.placeId)).toEqual(
      ordered.slice().sort(),
    );
  });

  it('findPlace throwing is treated as ineligible rather than trusted', async () => {
    const findPlaceSpy = vi.fn(async () => {
      throw new Error('db unavailable');
    });
    await expectAsyncError(
      () =>
        validateCollectionResponse(responseBody(placeIds), {
          ...validateOptions,
          findPlace: findPlaceSpy,
        }),
      COLLECTION_ERROR_CODES.INELIGIBLE_PLACE,
      'semantic',
    );
  });
  // T-PB-F4-C3-2F3: frozen owner-approved exact typed money grounding.
  const typedPlaceIds = placeIds.slice(0, 8);
  const typedToolResults: ToolEvidenceSource[] = [
    {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      tool: 'search_places',
      callId: 'typed-search',
      data: {
        items: typedPlaceIds.map((id) => ({
          id,
          name: `Place ${id}`,
          type: 'museum',
          district: 'Quan 1',
          priceLevel: 2,
          ticketPriceVnd: id === 'p003' ? 20_000 : 45_000,
          open: true,
        })),
        total: 12,
      },
    },
    {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      tool: 'get_weather',
      callId: 'typed-weather',
      data: { rain: 80, holiday: false },
    },
    {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      tool: 'get_profile',
      callId: 'typed-profile',
      data: {
        visitedPlaceIds: ['p001', 'p002'],
        spendingCapVnd: 200_000,
        effectiveCapVnd: 180_000,
      },
    },
    {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      tool: 'get_menu',
      callId: 'typed-menu',
      data: {
        placeId: 'p001',
        items: [
          { itemId: 'p001-m1', name: 'Drink', kind: 'drink', priceVnd: 45_000 },
          { itemId: 'p001-m2', name: 'Cake', kind: 'food', priceVnd: 999 },
        ],
      },
    },
    {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      tool: 'get_menu',
      callId: 'typed-menu-p003',
      data: {
        placeId: 'p003',
        items: [
          { itemId: 'p003-m1', name: 'Tea', kind: 'drink', priceVnd: 7_777 },
        ],
      },
    },
  ];

  function typedResponse(statements: Record<string, string>): string {
    return JSON.stringify({
      candidates: typedPlaceIds.map((placeId) => ({
        placeId,
        scores: { me: 8, m1: 6 },
        reasoning: {
          me: statements[placeId] ?? 'Fine place.',
          m1: 'Fine place.',
        },
      })),
    });
  }

  async function expectMoneyAccepted(
    statements: Record<string, string>,
  ): Promise<void> {
    await validateCollectionResponse(typedResponse(statements), {
      ...validateOptions,
      toolResults: typedToolResults,
    });
  }

  async function expectMoneyRejected(
    statements: Record<string, string>,
  ): Promise<void> {
    await expectAsyncError(
      () =>
        validateCollectionResponse(typedResponse(statements), {
          ...validateOptions,
          toolResults: typedToolResults,
        }),
      COLLECTION_ERROR_CODES.REASONING_INVALID,
      'semantic',
    );
  }

  describe('A. Exact equality (ticketPriceVnd = 45000)', () => {
    it('accepts exact plain and canonical comma-grouped VND amounts', async () => {
      for (const statement of [
        'Ticket price is 45000 VND.',
        'Ticket price is 45,000 VND.',
        'Ticket price is 45000 vnd.',
      ]) {
        await expectMoneyAccepted({ p001: statement });
      }
    });

    it('rejects substring collisions and off-by-one amounts', async () => {
      for (const amount of [
        '4500',
        '5000',
        '44999',
        '45001',
        '145000',
        '450000',
        '00045000',
        '9007199254740993',
        '999999999999999999999',
      ]) {
        await expectMoneyRejected({
          p001: `Ticket price is ${amount} VND.`,
        });
      }
    });
  });

  describe('B. Unsupported formatting and evasion', () => {
    it('rejects malformed numeric grammar and non-canonical separators', async () => {
      for (const expression of [
        '45.000 VND',
        '45 000 VND',
        '45,00 VND',
        '4,5000 VND',
        '45,000.00 VND',
        '45.5k VND',
        '45k VND',
      ]) {
        await expectMoneyRejected({
          p001: `Ticket price is ${expression}.`,
        });
      }
    });

    it('rejects unsupported currency markers, prefixes and approximations', async () => {
      for (const expression of [
        'VND 45000',
        '45000\u0111',
        '45000\u20ab',
        '45000 dong',
        '45000 \u0111\u1ed3\u006e\u0067',
        '45000d',
        '~45000 VND',
        'about 45000 VND',
        'around 45000 VND',
        'roughly 45000 VND',
        '\u224845000 VND',
      ]) {
        await expectMoneyRejected({
          p001: `Ticket price is ${expression}.`,
        });
      }
    });

    it('rejects Unicode whitespace and zero-width separator evasion', async () => {
      for (const separator of [
        '\u00a0',
        '\u200b',
        '\u200c',
        '\u200d',
        '\ufeff',
        '\u2060',
      ]) {
        await expectMoneyRejected({
          p001: `Ticket price is 45000${separator}VND.`,
        });
        await expectMoneyRejected({
          p001: `Ticket price is 45000 VND${separator}.`,
        });
        await expectMoneyRejected({
          p001: `Ticket price is ${separator}45000 VND.`,
        });
        await expectMoneyRejected({
          p001: `Ticket price is 45${separator}000 VND.`,
        });
      }
    });
  });

  describe('C. Typed evidence isolation', () => {
    it('rejects claims grounded only in non-monetary evidence fields', async () => {
      for (const statement of [
        'Ticket price is 80 VND.',
        'Ticket price is 12 VND.',
        'Ticket price is 2 VND.',
        'Ticket price is 2026 VND.',
        'Ticket price is 60 VND.',
        'Ticket price is 8 VND.',
        'Ticket price is 10 VND.',
      ]) {
        await expectMoneyRejected({ p001: statement });
      }
    });

    it('rejects cross-role attribution between cap, ticket and menu roles', async () => {
      for (const statement of [
        'Ticket price is 200000 VND.',
        'Drink price is 200000 VND.',
        'Menu item p003-m1 is 7777 VND.',
        'Ticket price is 999 VND.',
        'Ticket price is 7777 VND.',
      ]) {
        await expectMoneyRejected({ p001: statement });
      }
    });

    it('rejects total trip cost, combined cost and calculated sums', async () => {
      for (const statement of [
        'Total trip cost is 45000 VND.',
        'Combined cost is 45000 VND.',
        'Total cost is 200000 VND.',
        'Ticket price is 45000 VND plus 999 VND.',
        'Ticket price is 45000 VND and 45000 VND.',
        'The sum equals 45999 VND.',
      ]) {
        await expectMoneyRejected({ p001: statement });
      }
    });
  });

  describe('D. Valid typed claims', () => {
    it('accepts ticket, menu-item and spending-cap claims from their own roles', async () => {
      await expectMoneyAccepted({ p001: 'Ticket price is 45000 VND.' });
      await expectMoneyAccepted({ p001: 'Drink price is 45000 VND.' });
      await expectMoneyAccepted({ p001: 'Menu item p001-m2 is 999 VND.' });
      await expectMoneyAccepted({ p001: 'Spending cap is 200000 VND.' });
      await expectMoneyAccepted({ p001: 'Effective cap is 180000 VND.' });
      await expectMoneyAccepted({ p001: 'Admission is 45,000 VND.' });
    });

    it('enforces menu item identity where available', async () => {
      await expectMoneyAccepted({
        p001: 'Menu item p001-m1 is 45000 VND.',
      });
      await expectMoneyRejected({
        p001: 'Menu item p001-m2 is 45000 VND.',
      });
      await expectMoneyRejected({
        p003: 'Menu item p001-m1 is 45000 VND.',
      });
    });
  });

  describe('E. Place attribution', () => {
    it('never lets one place evidence ground another place claim', async () => {
      await expectMoneyAccepted({ p001: 'Ticket price is 45000 VND.' });
      await expectMoneyRejected({ p003: 'Ticket price is 45000 VND.' });
      await expectMoneyAccepted({ p003: 'Ticket price is 20000 VND.' });
      await expectMoneyRejected({ p003: 'Spending cap is 200000 VND.' });
      await expectMoneyAccepted({ p002: 'Spending cap is 200000 VND.' });
      await expectMoneyRejected({ p003: 'Menu item p001-m1 is 45000 VND.' });
    });
  });

  describe('F. Multiple and combined claims', () => {
    it('rejects when any individual claim in a statement fails', async () => {
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND and 999 VND.',
      });
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND and 999\u20ab.',
      });
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND. Ticket price is 5000 VND.',
      });
    });

    it('accepts multiple independently grounded claims with matching roles', async () => {
      await expectMoneyAccepted({
        p001: 'Ticket price is 45000 VND. Menu item p001-m2 is 999 VND. Spending cap is 200000 VND.',
      });
    });

    it('rejects computed sums even when the result equals another evidence value', async () => {
      await expectMoneyRejected({
        p001: 'The combined total trip cost is 200000 VND.',
      });
    });
  });

  describe('G. Non-monetary regression', () => {
    it('accepts ordinary numeric statements without monetary claims', async () => {
      for (const statement of [
        '45 min walk',
        'open on 2026-12-30',
        'score 9 out of 10',
        'p00450 is nice',
        '8 candidates',
        'Open 08:00 to 20:00 with 60 min typical duration.',
      ]) {
        await expectMoneyAccepted({ p001: statement });
      }
    });
  });

  // T-PB-F4-C3-2F4: D3-P0-1 and D3-P1-2 regression suites.
  describe('I. D3-P0-1 stateless unsupported-currency scanner', () => {
    const unsupportedDong = `Ticket price is 45000\u0111\u1ed3\u006e\u0067.`;

    it('rejects repeated identical unsupported-currency responses on >= 6 consecutive calls', async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await expectMoneyRejected({ p001: unsupportedDong });
      }
    });

    it('rejects mixed canonical and unsupported claims in both candidate orders across repeated calls', async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await expectMoneyRejected({
          p001: 'Ticket price is 45000 VND.',
          p002: unsupportedDong,
        });
        await expectMoneyRejected({
          p001: unsupportedDong,
          p002: 'Ticket price is 45000 VND.',
        });
      }
    });

    it('rejects every frozen unsupported currency form', async () => {
      for (const expression of [
        '45000dong',
        '45000 dong',
        '45000\u20ab',
        '45000\u0111',
        '45000\u0111\u1ed3\u006e\u0067',
        '45000d',
        '45000k',
      ]) {
        await expectMoneyRejected({
          p001: `Ticket price is ${expression}.`,
        });
      }
    });
  });

  describe('J. D3-P1-2 amount-to-role attribution', () => {
    it('rejects the reported cross-role 45000 VND ticket/menu sentence', async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await expectMoneyRejected({
          p001: 'Ticket price is 45000 VND and 45000 VND is the menu price.',
        });
      }
    });

    it('accepts valid ticket and menu claims in separate clauses with matching evidence', async () => {
      await expectMoneyAccepted({
        p001: 'Ticket price is 45000 VND and menu item p001-m2 is 999 VND.',
      });
      await expectMoneyAccepted({
        p001: 'Ticket price is 45000 VND. Menu item p001-m2 is 999 VND. Spending cap is 200000 VND.',
      });
    });

    it('accepts the valid independent spending-cap plus ticket example', async () => {
      await expectMoneyAccepted({
        p001: 'Spending cap 200000 VND and ticket 45000 VND.',
      });
      await expectMoneyAccepted({
        p001: 'ticket 45000 VND and Spending cap 200000 VND.',
      });
    });

    it('never grounds a ticket claim with menu evidence or a menu claim with ticket evidence', async () => {
      await expectMoneyRejected({
        p001: 'Ticket price is 25000 VND and menu item p001-m1 is 45000 VND.',
      });
      await expectMoneyRejected({
        p001: 'Menu item p001-m1 is 45000 VND and ticket price is 25000 VND.',
      });
      await expectMoneyRejected({
        p001: 'Menu item p001-m2 is 45000 VND.',
      });
    });

    it('rejects a single amount with multiple possible roles', async () => {
      await expectMoneyRejected({ p001: 'Ticket and menu: 45000 VND.' });
      await expectMoneyRejected({ p001: 'Menu and spending cap: 45000 VND.' });
    });

    it('rejects role-less monetary amounts', async () => {
      await expectMoneyRejected({ p001: 'The price is 45000 VND.' });
      await expectMoneyRejected({ p001: 'It costs 200000 VND.' });
    });

    it('is invariant to reordering claims and candidate order', async () => {
      await expectMoneyRejected({
        p001: '45000 VND is the menu price. Ticket price is 45000 VND.',
        p002: 'Ticket price is 45000 VND and 45000 VND is the menu price.',
      });
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND and 45000 VND is the menu price.',
        p002: '45000 VND is the menu price. Ticket price is 45000 VND.',
      });
    });

    it('checks every amount in a response independently without globally banning conjunctions', async () => {
      await expectMoneyAccepted({
        p001: 'A 45000 VND ticket and a 200000 VND spending cap.',
        p002: 'The menu is great; the ticket price is 45000 VND.',
      });
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND. Ticket price is 5000 VND.',
      });
      await expectMoneyRejected({
        p001: 'Ticket price is 45000 VND and 999 VND.',
      });
    });
  });

  describe('H. Existing protection regression', () => {
    it('retains unsupported price, email, URL, control char and duplicate-key protections', async () => {
      for (const statement of [
        'costs 999999 VND',
        'contact me@x.com',
        'see https://x.com',
        'he\u0007llo',
      ]) {
        await expectMoneyRejected({ p001: statement });
      }

      const asciiDuplicate = `{"candidates":[{"placeId":"p001","scores":{"me":8,"me":9},"reasoning":{"me":"ok","m1":"ok"}}]}`;
      expectError(
        () =>
          parseCollectionResponse(asciiDuplicate, { activeAliases: aliases }),
        COLLECTION_ERROR_CODES.DUPLICATE_KEY,
        'parse',
      );

      const unicodeDuplicate = String.raw`{"candidates":[{"placeId":"p001","scores":{"me":8,"\u006de":9},"reasoning":{"me":"ok","m1":"ok"}}]}`;
      expectError(
        () =>
          parseCollectionResponse(unicodeDuplicate, {
            activeAliases: aliases,
          }),
        COLLECTION_ERROR_CODES.DUPLICATE_KEY,
        'parse',
      );
    });
  });
});
