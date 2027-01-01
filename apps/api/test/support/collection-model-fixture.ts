/**
 * Deterministic collection-stage model fixtures for PostgreSQL integration
 * tests that override only `AGENT_MODEL` and keep every production tool,
 * validator and repository.
 *
 * The 8 place ids come from the published `data/places.json` and
 * `data/menu_items.json` imported into the integration database. Place facts
 * are supplied by the real `search_places` tool, never by this fixture.
 *
 * Stage 1 (`POST /api/v1/planning-runs`) forbids schedule fields and requires
 * 8..12 candidates grounded in observed `search_places` tool results.
 */
const COLLECTION_PLACE_IDS = [
  'p001',
  'p002',
  'p003',
  'p004',
  'p005',
  'p006',
  'p007',
  'p008',
] as const;

/**
 * Builds the deterministic collection response for one set of active
 * participant aliases. Every candidate carries exactly one score and one
 * reasoning entry per alias, matching `validateCollectionResponse`'s exact
 * alias-coverage requirement. Aliases are never hardcoded to a group size.
 */
export function collectionResponseJson(
  activeAliases: readonly string[] = ['me'],
): string {
  const coverage = (value: (alias: string) => number | string) =>
    Object.fromEntries(activeAliases.map((alias) => [alias, value(alias)]));

  const candidates = COLLECTION_PLACE_IDS.map((placeId, index) => ({
    placeId,
    scores: coverage(() => 8),
    reasoning: coverage((alias) =>
      alias === 'me'
        ? `Checked museum option ${index + 1} grounded in search_places.`
        : `Checked museum option ${index + 1} for ${alias} grounded in search_places.`,
    ),
  }));

  return JSON.stringify({ candidates });
}

export const COLLECTION_RESPONSE_JSON = collectionResponseJson();

/**
 * Two-turn fake model response sequence: read places via the real
 * `search_places` tool, then return the grounded candidate list.
 * No user identity, name or email reaches the model.
 */
export function collectionModelResponses(
  activeAliases: readonly string[] = ['me'],
): readonly [
  {
    readonly kind: 'tool-calls';
    readonly calls: readonly [
      {
        readonly id: string;
        readonly name: string;
        readonly arguments: object;
      },
    ];
  },
  { readonly kind: 'final'; readonly content: string },
] {
  return [
    {
      kind: 'tool-calls',
      calls: [{ id: 'search-places', name: 'search_places', arguments: {} }],
    },
    { kind: 'final', content: collectionResponseJson(activeAliases) },
  ];
}
