/**
 * The date a person reads on their own clock, `YYYY-MM-DD`: what a tag or status step is stamped with.
 *
 * When to use: every place that stamps or compares a calendar date (tags, status steps, a Task's
 * `defer_until`, the age of a note) uses this one rule, never the UTC date of an instant.
 */
export function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
