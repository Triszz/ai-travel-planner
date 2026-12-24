/**
 * The "your places" domain: a member's want-to-go list.
 *
 * A saved place is an intention ("I want to go here"), which is deliberately
 * not the same fact as a visit (a check-in) or as a place that merely appears
 * in a plan. Only the want-to-go list is modelled here; a check-in, the map of
 * visits and reviews are separate features of the same brief part.
 */
export interface SavedPlaceEntry {
  /** The dataset id of the place, for example `p001`. */
  readonly placeId: string;
  /** ISO 8601, when the member saved it. */
  readonly savedAt: string;
}

/**
 * A saved place with the few fields a list needs to be readable.
 *
 * The full place is still served by `GET /places/:placeId`; this is a summary,
 * so a list of twenty entries does not carry twenty menus.
 */
export interface SavedPlaceSummary extends SavedPlaceEntry {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
}

/** What the list returns: the entries and how many there are. */
export interface SavedPlaceList {
  readonly items: readonly SavedPlaceSummary[];
  readonly total: number;
}
