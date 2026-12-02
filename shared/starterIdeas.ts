/**
 * Platform starter ideas (Tim, point 9; boards ST1 and ST2).
 *
 * Ten ideas that work in any city. Each is a `collab_ideas` row with
 * `isStarter = true`, `openToPeople = true`, `listed = false` and no host
 * (`hostUserId = null`) until someone takes it. Each shows three upcoming
 * moments, about 1, 2 and 3 weeks ahead on its usual day and time, which move
 * forward every week by themselves. Nothing is booked and nothing goes to a
 * venue: people say "I'm in" on the moments that suit them.
 *
 * What a starter idea needs beyond the normal idea columns (its group, what it
 * needs, its usual day and time) is kept in `typeDetails.starter`, so the idea
 * table needs no new column. Read it with `starterMetaOf`.
 */

import { CATEGORY_GROUPS, type EventCategoryId } from "./eventCategories";
import type { IdeaDateOption } from "./ideaDates";

/** Board ST1, "Moments shown: 3". */
export const STARTER_MOMENTS = 3;
/** Board ST1, "Nudge at 8 people in" (per moment). */
export const STARTER_NUDGE_AT = 8;
/** Board ST1, "Label on the card", so nobody thinks a host has confirmed it. */
export const STARTER_LABEL = "Great suggestion";
/** Stored as the poster's role on a starter idea. */
export const STARTER_POSTER_ROLE = "platform";

/** 0 = Sunday … 6 = Saturday, as in Date#getUTCDay. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const WEEKDAYS: Array<{ id: Weekday; label: string }> = [
  { id: 1, label: "Mon" },
  { id: 2, label: "Tue" },
  { id: 3, label: "Wed" },
  { id: 4, label: "Thu" },
  { id: 5, label: "Fri" },
  { id: 6, label: "Sat" },
  { id: 0, label: "Sun" },
];

export type StarterMeta = {
  /** One of the 7 groups. */
  group: EventCategoryId;
  /** An activity id from the same list, when one fits. */
  activity: string | null;
  /** Board ST1 "Needs": "A place for coffee", "Nothing". */
  needs: string | null;
  /** The usual day and time the moments are made from. */
  day: Weekday | null;
  time: string | null;
};

export type StarterSeed = {
  title: string;
  description: string;
  group: EventCategoryId;
  activity: string | null;
  needs: string;
  day: Weekday;
  time: string;
};

/** The ten ideas of board ST1, in its order. */
export const STARTER_SEEDS: StarterSeed[] = [
  { title: "Run + coffee", description: "Easy run, then coffee together.", group: "move", activity: "running", needs: "A place for coffee", day: 6, time: "09:00" },
  { title: "Walk or hike", description: "A walk or an easy hike, at a pace everyone can talk.", group: "outdoors", activity: "hiking", needs: "Nothing", day: 0, time: "10:00" },
  { title: "Book club meetup", description: "Bring the book you are reading and talk about it over a drink.", group: "culture", activity: "book_club", needs: "A café", day: 3, time: "19:30" },
  { title: "Swim club", description: "Swim together, every level welcome.", group: "move", activity: "swimming", needs: "A pool or open water", day: 6, time: "10:00" },
  { title: "HIIT in the park", description: "A short high-energy workout outdoors, no kit needed.", group: "move", activity: "hiit_gym", needs: "Nothing", day: 2, time: "19:00" },
  { title: "Expat meetup", description: "New in town or here for years: meet people over a drink.", group: "social", activity: null, needs: "A bar or café", day: 4, time: "19:30" },
  { title: "Yoga in the park", description: "An open yoga session outdoors. Bring a mat or a towel.", group: "recover", activity: "yoga", needs: "Nothing", day: 0, time: "09:30" },
  { title: "Board games night", description: "Games on the table, new people around it.", group: "social", activity: "board_games", needs: "A café or bar", day: 5, time: "19:30" },
  { title: "Coworking day", description: "Work side by side for the day, lunch together.", group: "business", activity: "coworking_day", needs: "A coworking space", day: 4, time: "10:00" },
  { title: "Sauna and cold plunge", description: "Heat, cold and a calm chat in between.", group: "recover", activity: "sauna", needs: "A sauna venue", day: 6, time: "11:00" },
];

const GROUP_IDS = new Set<string>(CATEGORY_GROUPS.map((group) => group.id));
const ACTIVITY_IDS = new Set<string>(CATEGORY_GROUPS.flatMap((group) => group.activities.map((activity) => activity.id)));
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function asWeekday(value: unknown): Weekday | null {
  const day = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6 ? (day as Weekday) : null;
}

/** The starter fields of an idea row, or null for an ordinary idea. */
export function starterMetaOf(idea: { isStarter?: boolean | null; typeDetails?: unknown } | null | undefined): StarterMeta | null {
  if (!idea?.isStarter) return null;
  const raw = (idea.typeDetails as any)?.starter ?? {};
  return sanitiseStarterMeta(raw);
}

export function sanitiseStarterMeta(raw: any): StarterMeta {
  const group = typeof raw?.group === "string" && GROUP_IDS.has(raw.group) ? (raw.group as EventCategoryId) : "social";
  const activity = typeof raw?.activity === "string" && ACTIVITY_IDS.has(raw.activity) ? raw.activity : null;
  const needs = typeof raw?.needs === "string" && raw.needs.trim() ? raw.needs.trim().slice(0, 80) : null;
  const time = typeof raw?.time === "string" && TIME.test(raw.time) ? raw.time : null;
  return { group, activity, needs, day: asWeekday(raw?.day), time };
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

/** "2026-12-05" → "d20261205": stable, so a vote stays on its moment when the list moves on. */
export function momentId(day: string): string {
  return `d${day.replace(/-/g, "")}`;
}

/** Today in a time zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * The next `count` moments on a weekday at a time, strictly after `today`:
 * on Wed 2 Dec a Saturday idea gets Sat 5, 12 and 19 Dec (board ST2).
 */
export function upcomingMoments(day: Weekday, time: string | null, today: string, count = STARTER_MOMENTS): IdeaDateOption[] {
  if (!DAY.test(today)) return [];
  let gap = (day - weekdayOf(today) + 7) % 7;
  if (gap === 0) gap = 7;
  const first = addDays(today, gap);
  return Array.from({ length: count }, (_, index) => {
    const start = addDays(first, index * 7);
    return { id: momentId(start), start, end: null, time: time && TIME.test(time) ? time : null };
  });
}

/**
 * Moves the moments forward (board ST1: "They move forward every week by
 * themselves"). Moments from today on are kept as they are, with their votes;
 * passed ones go; new ones are added a week apart on the usual day until there
 * are `count` again. Without a usual day the list only loses passed moments.
 * Returns null when nothing changes.
 */
export function rollMoments(
  options: IdeaDateOption[] | null | undefined,
  meta: Pick<StarterMeta, "day" | "time">,
  today: string,
  count = STARTER_MOMENTS,
): IdeaDateOption[] | null {
  const current = options ?? [];
  const kept = current.filter((option) => (option.end || option.start) >= today);
  const next = [...kept];
  if (meta.day != null && next.length < count) {
    const last = next.map((option) => option.start).sort().pop();
    // After the last kept moment, or after today when none is left.
    const fresh = upcomingMoments(meta.day, meta.time, last ?? today, count);
    const used = new Set(next.map((option) => option.id));
    for (const option of fresh) {
      if (next.length >= count) break;
      if (used.has(option.id) || next.some((entry) => entry.start === option.start)) continue;
      next.push(option);
      used.add(option.id);
    }
  }
  const same = next.length === current.length && next.every((option, index) => option.id === current[index]?.id);
  return same ? null : next;
}

/** Input from the admin form, checked. Throws a readable message when it cannot be saved. */
export type StarterInput = {
  title: string;
  description: string | null;
  photoUrl: string | null;
  city: string;
  meta: StarterMeta;
  dateOptions: unknown;
  published: boolean;
};

export function readStarterInput(body: any, fallbackCity?: string | null): StarterInput {
  const title = String(body?.title ?? "").trim().slice(0, 120);
  if (!title) throw new Error("A starter idea needs a title");
  const city = String(body?.city ?? fallbackCity ?? "").trim().slice(0, 80);
  if (!city) throw new Error("Pick a city for the starter idea");
  const description = String(body?.description ?? "").trim().slice(0, 600) || null;
  const photo = String(body?.photoUrl ?? "").trim();
  const photoUrl = /^(https?:\/\/|\/)/i.test(photo) ? photo.slice(0, 500) : null;
  return {
    title,
    description,
    photoUrl,
    city,
    meta: sanitiseStarterMeta(body ?? {}),
    dateOptions: body?.dateOptions,
    published: body?.published !== false,
  };
}
