/**
 * Repeat in the event builder (Tim, 30 Nov; board BuildDate, page 6): Just
 * once | Every week | Every 2 weeks | Every month. Every repeat becomes its
 * own event, so people can book day by day.
 */

export type EventRepeat = "none" | "weekly" | "every_2_weeks" | "monthly";
export const EVENT_REPEATS: Array<{ id: EventRepeat; label: string }> = [
  { id: "none", label: "Just once" },
  { id: "weekly", label: "Every week" },
  { id: "every_2_weeks", label: "Every 2 weeks" },
  { id: "monthly", label: "Every month" },
];

/** At most this many events from one series, the first included. */
export const REPEAT_MAX_EVENTS = 26;

export function isEventRepeat(value: unknown): value is EventRepeat {
  return EVENT_REPEATS.some((entry) => entry.id === value);
}

/**
 * The days of the repeats after the first, up to and including `until`.
 * Days are YYYY-MM-DD in the event's own calendar. A monthly repeat on the
 * 31st falls on the last day of a shorter month.
 */
export function repeatDays(firstDay: string, repeat: EventRepeat, untilDay: string | null | undefined): string[] {
  if (repeat === "none" || !untilDay || !/^\d{4}-\d{2}-\d{2}$/.test(firstDay) || !/^\d{4}-\d{2}-\d{2}$/.test(untilDay)) return [];
  const [year, month, day] = firstDay.split("-").map(Number);
  const out: string[] = [];
  for (let step = 1; out.length < REPEAT_MAX_EVENTS - 1; step += 1) {
    let date: Date;
    if (repeat === "monthly") {
      const target = new Date(Date.UTC(year, month - 1 + step, 1));
      const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
      date = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)));
    } else {
      date = new Date(Date.UTC(year, month - 1, day + step * (repeat === "weekly" ? 7 : 14)));
    }
    const iso = date.toISOString().slice(0, 10);
    if (iso > untilDay) break;
    out.push(iso);
  }
  return out;
}
