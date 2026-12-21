/**
 * The date of day `index` (0 = the first) of an event's plan. A day keeps its
 * own date when it has a valid one. Days made elsewhere (the venue setup form
 * writes them without one) are counted from the event's start, so the
 * builder's Plan step never shows an invalid date.
 */
export function planDayDate(value: unknown, start: unknown, index: number): Date | null {
  const own = value instanceof Date || typeof value === "string" || typeof value === "number" ? new Date(value) : null;
  if (own && !Number.isNaN(own.getTime())) return own;
  return countedPlanDay(start, index);
}

/** The event's start plus `index` days, or null without a valid start. */
export function countedPlanDay(start: unknown, index: number): Date | null {
  const from = start instanceof Date || typeof start === "string" || typeof start === "number" ? new Date(start) : null;
  if (!from || Number.isNaN(from.getTime())) return null;
  const date = new Date(from);
  date.setDate(from.getDate() + index);
  return date;
}

/** Is this a date that can be shown? */
export function isShowableDate(value: unknown): value is Date | string | number {
  if (!(value instanceof Date || typeof value === "string" || typeof value === "number")) return false;
  return !Number.isNaN(new Date(value).getTime());
}
