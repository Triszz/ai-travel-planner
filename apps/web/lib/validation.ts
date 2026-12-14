/**
 * The input checks the planning form shares between the browser and the
 * server.
 *
 * The same rules run in the client component, for an immediate Vietnamese
 * message, and in the server action, because the action is reachable by a
 * direct POST and the page that rendered the form is never the authority. The
 * backend validates everything again: these checks only avoid a round trip.
 *
 * `todayInVietnam` is here too: the page and the action need the same "today"
 * boundary, read in `Asia/Ho_Chi_Minh` rather than the process's time zone.
 */

const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";

const VIETNAM_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: VIETNAM_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today in Vietnam, as `YYYY-MM-DD`. */
export function todayInVietnam(now: Date = new Date()): string {
  const parts = VIETNAM_DATE.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** A `YYYY-MM-DD` string that names a real calendar day. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/**
 * A UUID in the canonical 8-4-4-4-12 form.
 *
 * Group and plan ids are UUIDs, and a malformed one is answered with the
 * uniform 404 by the backend, so the form rejects it first with a message that
 * actually names the problem.
 */
export function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
