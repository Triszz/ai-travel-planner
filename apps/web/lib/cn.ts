/**
 * Joins class names, dropping empty values.
 *
 * The components take a `className` prop so a page can adjust spacing without
 * the component growing an option for every variation. No dependency is
 * needed for that: the list is short and always static.
 */
export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter((value): value is string => Boolean(value)).join(" ");
}
