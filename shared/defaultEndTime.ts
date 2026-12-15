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
 * An end that cannot be right for this start: not a clock time, or on a
 * one-day event at or before the start. The wrapped default itself (start
 * 23:30, end 01:30) is the one end that is allowed to be "before" the start.
 */
function endIsWrong(start: string, end: string, sameDay: boolean): boolean {
  const to = minutesOf(end);
  if (to === null) return true;
  const from = minutesOf(start);
  if (from === null || !sameDay) return false;
  return to <= from && end.slice(0, 5) !== defaultEndTime(start);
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
