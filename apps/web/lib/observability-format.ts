/**
 * How an observability value is displayed.
 *
 * The one rule that matters: an unavailable value is never shown as zero. A
 * metric with no sample is "unavailable" with its reason, and a metric that is
 * genuinely zero says "0". These functions are pure so they can be tested
 * without a browser or a server.
 */

/** A metric that exists but has no sample yet. */
export const NO_SAMPLE = "chưa có dữ liệu";

/** A metric that cannot be computed at all. */
export function unavailable(reason: string): string {
  return `không có sẵn: ${reason}`;
}

/** A percentage, one decimal, or the no-sample marker. `null` is never 0%. */
export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return NO_SAMPLE;
  }

  return `${value.toFixed(1)}%`;
}

/** A 0..1 rate as a percentage. */
export function rate(value: number | null | undefined): string {
  return value === null || value === undefined
    ? NO_SAMPLE
    : `${(value * 100).toFixed(1)}%`;
}

/** Whole milliseconds, with the seconds in parentheses when large. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) {
    return NO_SAMPLE;
  }

  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }

  return `${(ms / 1000).toFixed(2)} s`;
}

/** A count. Zero is a real answer here, so it is shown as 0. */
export function count(value: number | null | undefined): string {
  return value === null || value === undefined ? NO_SAMPLE : String(value);
}

/**
 * Integer micro-USD as dollars, at most six decimals and never rounded up.
 *
 * The backend keeps money as whole micro-USD (1 USD = 1_000_000), so the
 * division here is the only place a display turns it into dollars. Trailing
 * zeros are dropped, so a micro-priced call stays readable.
 */
export function usd(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) {
    return NO_SAMPLE;
  }

  const sign = micros < 0 ? "-" : "";
  const absolute = Math.abs(micros);
  const dollars = Math.floor(absolute / 1_000_000);
  const fraction = String(absolute % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "");

  return `${sign}$${dollars}${fraction === "" ? "" : `.${fraction}`}`;
}

/** A decimal average, two places, or the no-sample marker. */
export function average(value: number | null | undefined): string {
  return value === null || value === undefined ? NO_SAMPLE : value.toFixed(2);
}

/**
 * An instant, in UTC and explicitly labelled.
 *
 * The API reports UTC, and the operators are not in it, so the zone is shown
 * with the time instead of being left to the reader.
 */
export function instantUtc(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) {
    return NO_SAMPLE;
  }

  const parsed = Date.parse(iso);

  if (Number.isNaN(parsed)) {
    return "không đọc được thời gian";
  }

  return `${new Date(parsed).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

/** A tool-call structure verdict, as a tone for a badge. */
export function structureTone(
  value: string | null | undefined,
): "success" | "danger" | "warning" | "neutral" {
  if (value === "valid") return "success";
  if (value === "invalid") return "danger";
  if (value === "not_checked") return "warning";

  return "neutral";
}

/** The SLO state, as a tone. Unknown is never green. */
export function sloTone(
  state: string | null | undefined,
): "success" | "danger" | "warning" | "neutral" {
  if (state === "HEALTHY") return "success";
  if (state === "BREACHED") return "danger";
  if (state === "INSUFFICIENT_DATA") return "warning";

  return "neutral";
}

/** The alert status, as a tone. */
export function alertTone(
  status: string | null | undefined,
): "danger" | "success" | "neutral" {
  if (status === "firing") return "danger";
  if (status === "resolved") return "success";

  return "neutral";
}
