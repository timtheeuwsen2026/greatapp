/**
 * The end time of an event, derived from its start (Tim, 15 Dec).
 *
 * "End time defaults to start + 2 hours and is editable. Never empty and never
 * 00:22." Both builders (the idea flow and the event builder) use these three
 * functions, so a start time and its end time behave the same everywhere.
 *
 * Times are plain "HH:MM" clock strings, the same shape an <input type="time">
 * and the draft columns hold. Nothing here reads the clock: a time that nobody
 * chose is never made up.
 */

/** How long an event lasts when only its start is known. */
export const DEFAULT_EVENT_HOURS = 2;

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

/** "18:30" (or "18:30:00") as minutes after midnight, null when it is not a clock time. */
function minutesOf(value: string | null | undefined): number | null {
  const match = CLOCK.exec(String(value ?? "").trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** True for a usable "HH:MM" time. */
export function isClockTime(value: string | null | undefined): boolean {
  return minutesOf(value) !== null;
}

/**
 * The start plus two hours, wrapping past midnight: 18:00 gives 20:00 and
 * 23:30 gives 01:30. A start that is not a clock time gives "" (no default
 * start is invented, so there is no default end either).
 */
export function defaultEndTime(start: string): string {
  const from = minutesOf(start);
  if (from === null) return "";
  const to = (from + DEFAULT_EVENT_HOURS * 60) % (24 * 60);
  return `${String(Math.floor(to / 60)).padStart(2, "0")}:${String(to % 60).padStart(2, "0")}`;
}

/**
 * How long a one-day event may run past midnight. An end at or before the
 * start is read as the next day (the same as eventEndsAt does) only while the
 * event then lasts no more than this: 22:00 to 00:15 is a late night, 18:00 to
 * 17:00 (23 hours) is a typo.
 */
export const MAX_PAST_MIDNIGHT_HOURS = 12;

/**
 * True when this end can be right for this start on a one-day event: later
 * the same day, or at or before the start and so the next day, as long as the
 * event then lasts no more than 12 hours (22:00 to 00:15, 23:30 to 00:30, and
 * the wrapped default 23:30 to 01:30). False when either is not a clock time.
 * The event builder and the idea builder both ask this, so an end that one of
 * them takes is never refused or replaced by the other.
 */
export function oneDayEndFits(start: string | null | undefined, end: string | null | undefined): boolean {
  const from = minutesOf(start);
  const to = minutesOf(end);
  if (from === null || to === null) return false;
  if (to > from) return true;
  return to + 24 * 60 - from <= MAX_PAST_MIDNIGHT_HOURS * 60;
}

/**
 * An end that cannot be right for this start: not a clock time, or on a
 * one-day event at or before the start by more than a night out (see
 * oneDayEndFits).
 */
function endIsWrong(start: string, end: string, sameDay: boolean): boolean {
  if (minutesOf(end) === null) return true;
  if (minutesOf(start) === null || !sameDay) return false;
  return !oneDayEndFits(start, end);
}

/**
 * What the end time should be after the start was set, changed, or loaded.
 *
 * - The end follows the start while nobody has edited it: it is empty, or it
 *   is still the default of the previous start.
 * - A hand-edited end is kept, unless on a one-day event it is now at or
 *   before the start, or it is not a time at all: then it is start + 2 hours.
 * - No start, no default: an end that was only derived is cleared with it, an
 *   end somebody typed stays.
 *
 * `previousStart` is the start before this change ("" or left out when loading
 * a draft or a prefill, where nothing is known to be derived).
 */
export function endTimeFor(args: {
  start: string | null | undefined;
  end: string | null | undefined;
  previousStart?: string | null;
  /** False for a trip that ends on a later day: its end time is on that day. */
  sameDay: boolean;
}): string {
  const start = String(args.start ?? "").trim();
  const end = String(args.end ?? "").trim();
  const previous = String(args.previousStart ?? "").trim();
  const followed = !!previous && end !== "" && end === defaultEndTime(previous);

  if (!isClockTime(start)) return followed ? "" : end;
  if (end === "" || followed || endIsWrong(start, end, args.sameDay)) return defaultEndTime(start);
  return end;
}
