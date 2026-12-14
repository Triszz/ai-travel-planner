/** Formatting helpers shared by every page. */

/** An amount in VND, e.g. `120.000đ`. Integer money only. */
export function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat("vi-VN").format(amount)}đ`;
}

/** A `YYYY-MM-DD` date as `dd/mm/yyyy`, without a timezone shift. */
export function formatDate(date: string): string {
  const [year, month, day] = date.split("-");

  if (year === undefined || month === undefined || day === undefined) {
    return date;
  }

  return `${day}/${month}/${year}`;
}

/** `HH:MM` of an ISO 8601 datetime, read as written (the API sends +07:00). */
export function formatClock(iso: string): string {
  const match = /T(\d{2}:\d{2})/.exec(iso);

  return match?.[1] ?? iso;
}

/** An RFC 3339 timestamp in Vietnam locale, for display only. */
export function formatDateTime(iso: string): string {
  const parsed = new Date(iso);

  return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleString("vi-VN");
}
