/**
 * Date options on an idea (Tim, 30 Nov; boards L1b, U8, SW4).
 *
 * An idea has 0 to 4 options. Each is a moment (a day, maybe with a time) or a
 * period (a from and a to, for retreats). When someone says "I'm in" they tick
 * the options they can do: that is the vote. The owner sees the count per
 * option and picks one.
 */

export type IdeaDateOption = {
  /** Stable within the idea: "o1", "o2", … */
  id: string;
  /** YYYY-MM-DD */
  start: string;
  /** YYYY-MM-DD, only for a period. */
  end?: string | null;
  /** HH:MM, only for a moment. */
  time?: string | null;
};

export const DATE_OPTIONS_MIN = 2;
export const DATE_OPTIONS_MAX = 4;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function realDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Options as stored: checked, de-duplicated, at most four, ids kept or given. */
export function sanitiseDateOptions(raw: unknown): IdeaDateOption[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaDateOption[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Record<string, unknown>;
    if (!realDay(value.start)) continue;
    const end = realDay(value.end) && String(value.end) >= String(value.start) ? String(value.end) : null;
    const time = !end && typeof value.time === "string" && TIME.test(value.time) ? value.time : null;
    const key = `${value.start}|${end ?? ""}|${time ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = typeof value.id === "string" && /^[a-z0-9_-]{1,40}$/i.test(value.id) ? value.id : "";
    out.push({ id, start: String(value.start), end, time });
    if (out.length >= DATE_OPTIONS_MAX) break;
  }
  // Ids are unique within the idea: a missing or repeated one gets the next free "oN".
  const used = new Set<string>();
  for (const option of out) {
    if (option.id && !used.has(option.id)) {
      used.add(option.id);
      continue;
    }
    option.id = "";
  }
  let next = 1;
  for (const option of out) {
    if (option.id) continue;
    while (used.has(`o${next}`)) next += 1;
    option.id = `o${next}`;
    used.add(option.id);
  }
  return out;
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function day(value: string): Date {
  return new Date(`${value}T12:00:00Z`);
}

/** "Wed 2 Dec · 19:00", or "2 Dec to 6 Dec" for a period. */
export function describeDateOption(option: IdeaDateOption): string {
  if (option.end) return `${shortDay.format(day(option.start))} to ${shortDay.format(day(option.end))}`;
  return [dayFormat.format(day(option.start)).replace(",", ""), option.time].filter(Boolean).join(" · ");
}

/** What a card says: "3 date options", or the one date or period. */
export function describeDateOptionsShort(options: IdeaDateOption[] | null | undefined): string | null {
  const list = options ?? [];
  if (list.length === 0) return null;
  if (list.length === 1) return describeDateOption(list[0]);
  const periods = list.every((option) => option.end);
  return `${list.length} ${periods ? "period options" : "date options"}`;
}

/** "Wed 2 Dec, Sat 5 Dec or Sun 6 Dec": the review row. */
export function describeDateOptionsLong(options: IdeaDateOption[] | null | undefined): string | null {
  const list = (options ?? []).map(describeDateOption);
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
}

/** Votes per option, most first; the first is the best fit (board SW4). */
export function tallyDateVotes(
  options: IdeaDateOption[],
  joins: Array<{ pickedOptionIds?: string[] | null }>,
): Array<{ option: IdeaDateOption; votes: number }> {
  const counts = new Map(options.map((option) => [option.id, 0]));
  for (const join of joins) {
    for (const id of Array.from(new Set(join.pickedOptionIds ?? []))) {
      if (counts.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return options
    .map((option, index) => ({ option, votes: counts.get(option.id) ?? 0, index }))
    .sort((a, b) => b.votes - a.votes || a.index - b.index)
    .map(({ option, votes }) => ({ option, votes }));
}

/** Only ids of this idea's options. */
export function sanitisePickedOptions(options: IdeaDateOption[], raw: unknown): string[] {
  const valid = new Set(options.map((option) => option.id));
  return Array.isArray(raw) ? Array.from(new Set(raw.map(String).filter((id) => valid.has(id)))) : [];
}

/** The first day of the idea, for sorting and the "less than 10 days away" checks. */
export function firstDateOf(options: IdeaDateOption[] | null | undefined): string | null {
  const list = (options ?? []).map((option) => option.start).sort();
  return list[0] ?? null;
}

/** The last day the idea could take place, so it leaves Events once it has passed. */
export function lastDateOf(options: IdeaDateOption[] | null | undefined): string | null {
  const list = (options ?? []).map((option) => option.end || option.start).sort();
  return list[list.length - 1] ?? null;
}
