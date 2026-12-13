/** The one definition of a plan id, shared by every plan route. */
const PLAN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlanId(value: string): boolean {
  return PLAN_ID_PATTERN.test(value);
}

/**
 * A strong ETag: one quoted value, no weak prefix and no wildcard.
 *
 * `If-Match` accepts only this form, so a weak or wildcard precondition is a
 * malformed request (400), never a stale revision (412).
 */
const STRONG_ETAG_PATTERN = /^"[\x21\x23-\x7E\x80-\xFF]+"$/;

export function isStrongEtag(value: string): boolean {
  return STRONG_ETAG_PATTERN.test(value);
}
