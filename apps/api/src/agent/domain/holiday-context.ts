import { forecastDay, type Weather } from './weather.js';

/**
 * The holiday context of a planning request, as one prompt line.
 *
 * A public holiday changes what a plan should expect: many businesses close or
 * keep shorter hours, and popular places are busier. The frozen weather file
 * publishes the holiday name per date, so this is the one place that turns it
 * into planning guidance.
 *
 * It is deliberately conservative:
 *
 * - It is grounded in the published data only. Nothing here knows a specific
 *   place's holiday hours, so it never claims a place is closed: it asks for the
 *   opening hours to be checked against the data the run already has.
 * - A date with no holiday, an unknown date, or no weather file at all yields
 *   `null`, and the caller's prompt is exactly what it was without holidays.
 *   Missing data is never read as "a holiday" or as "nothing special".
 */
export function holidayContextLine(
  weather: Weather | null,
  dates: readonly string[],
): string | null {
  if (!weather) {
    return null;
  }

  const holidays: string[] = [];

  for (const date of new Set(dates)) {
    const day = forecastDay(weather, date);

    if (day.kind === 'found' && day.holiday !== null) {
      holidays.push(`${date} is a public holiday (${day.holiday})`);
    }
  }

  if (holidays.length === 0) {
    return null;
  }

  return `Holiday notice: ${holidays.join('; ')}. Many businesses close or keep shorter hours and popular places are crowded, so check each place's opening hours before choosing it and prefer places whose hours clearly cover your stop. Do not assume a place is closed only because of the holiday.`;
}
