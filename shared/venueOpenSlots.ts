import { z } from "zod";

/**
 * A venue's open slot (Tim, 2 Dec, boards PF1, PF4 and PF5).
 *
 * The quick path for a venue: on one sheet it says what it is opening (a day
 * pass, a meeting room), on which weekdays, from when to when, how many spots,
 * the price per person and who it is open to. The slot repeats every week for
 * a number of weeks. Participants see it on the venue page and in Venues with
 * a Book button; communities and brands see it as open to collab when "Open
 * to" is more than Only bookings.
 *
 * A flash deal is not this: a flash deal is a lead with a date range and words
 * only. A slot has a time, spots and a price.
 *
 * Booking a slot sends a request to the venue in a deal room. Nothing is
 * charged and no spot is held until the venue says yes there, so the page
 * shows how many spots the venue opened, never "x left".
 */

export const SLOT_WEEKDAYS = [
  { id: "mon", label: "Mon", long: "Monday" },
  { id: "tue", label: "Tue", long: "Tuesday" },
  { id: "wed", label: "Wed", long: "Wednesday" },
  { id: "thu", label: "Thu", long: "Thursday" },
  { id: "fri", label: "Fri", long: "Friday" },
  { id: "sat", label: "Sat", long: "Saturday" },
  { id: "sun", label: "Sun", long: "Sunday" },
] as const;

export type SlotWeekday = (typeof SLOT_WEEKDAYS)[number]["id"];

/** Who a slot is open to, in the words of board PF4. */
export const SLOT_OPEN_TO = [
  { id: "bookings", label: "Only bookings" },
  { id: "group", label: "A group that brings people" },
  { id: "exchange", label: "Exchange" },
  { id: "sponsor", label: "Sponsor" },
] as const;

export type SlotOpenTo = (typeof SLOT_OPEN_TO)[number]["id"];

/** How many weeks a slot repeats. 1 is just the first week. */
export const SLOT_REPEAT_OPTIONS = [1, 2, 4, 8, 12] as const;

/**
 * What a block in the Schedule is (board D7). One slot is a single session.
 * Several hours is one opening: people book a spot within it (gym, coworking,
 * open studio). Full day blocked closes the day; that one is stored as a
 * blocked availability period, not as a slot.
 */
export const SLOT_KINDS = [
  { id: "slot", label: "One slot" },
  { id: "hours", label: "Several hours" },
] as const;
export type SlotKind = (typeof SLOT_KINDS)[number]["id"];

/** How the price is meant (board D7, Compensation). */
export const SLOT_PRICE_UNITS = [
  { id: "hour", label: "per hour" },
  { id: "person", label: "per person" },
  { id: "slot", label: "per slot" },
  { id: "different", label: "different" },
] as const;
export type SlotPriceUnit = (typeof SLOT_PRICE_UNITS)[number]["id"];

/**
 * An open slot expires when the venue has not confirmed it for this many days
 * (point 79a(13)): it leaves Events and Match until the venue confirms it in
 * Schedule, so nobody books a slot the venue forgot about.
 */
export const SLOT_CONFIRM_DAYS = 30;

export const SLOT_STATUSES = ["published", "draft", "withdrawn"] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export type OpenSlot = {
  id: string;
  venueId: string;
  title: string;
  weekdays: string[];
  startTime: string;
  endTime: string;
  spots: number;
  /** Per person. Null or 0 is free. */
  pricePerPerson: number | string | null;
  currency?: string | null;
  openTo: string[];
  /** The first day the slot can happen, YYYY-MM-DD. */
  startsOn: string;
  repeatWeeks: number;
  status: string;
  kind?: string | null;
  priceUnit?: string | null;
  priceNote?: string | null;
  /** When the venue last confirmed the slot is still open (ISO). */
  confirmedAt?: string | Date | null;
  updatedAt?: string | Date | null;
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_IDS = SLOT_WEEKDAYS.map((day) => day.id) as string[];
const OPEN_TO_IDS = SLOT_OPEN_TO.map((entry) => entry.id) as string[];

export const openSlotInputSchema = z
  .object({
    venueId: z.string().min(1, "Choose a venue"),
    title: z.string().trim().min(2, "Say what you are opening").max(120, "Keep it under 120 characters"),
    weekdays: z
      .array(z.string())
      .transform((days) => WEEKDAY_IDS.filter((id) => days.includes(id)))
      .refine((days) => days.length > 0, "Pick at least one day"),
    startTime: z.string().regex(TIME, "Choose a start time"),
    endTime: z.string().regex(TIME, "Choose an end time"),
    spots: z.coerce.number().int("Spots is a whole number").min(1, "At least 1 spot").max(1000, "At most 1000 spots"),
    pricePerPerson: z
      .union([z.coerce.number().min(0, "The price can't be below 0").max(100000), z.null()])
      .optional()
      .transform((value) => (value == null ? null : Math.round(value * 100) / 100)),
    currency: z.string().trim().length(3).optional().default("EUR").transform((value) => value.toUpperCase()),
    openTo: z
      .array(z.string())
      .optional()
      .default(["bookings"])
      .transform((list) => {
        const known = OPEN_TO_IDS.filter((id) => list.includes(id));
        return known.length ? known : ["bookings"];
      }),
    startsOn: z.string().regex(DAY, "Choose the first date"),
    repeatWeeks: z.coerce.number().int().min(1).max(52).optional().default(1),
    status: z.enum(["published", "draft"]).optional().default("published"),
    kind: z.enum(["slot", "hours"]).optional().default("slot"),
    priceUnit: z.enum(["hour", "person", "slot", "different"]).optional().default("person"),
    priceNote: z.string().trim().max(300).optional().nullable().transform((value) => (value ? value : null)),
  })
  .refine((input) => input.priceUnit !== "different" || !!input.priceNote, {
    message: "Say in words what you ask for this slot",
    path: ["priceNote"],
  })
  .refine((input) => input.endTime > input.startTime, {
    message: "The end time has to be after the start time",
    path: ["endTime"],
  });

export type OpenSlotInput = z.infer<typeof openSlotInputSchema>;

// ── Dates ────────────────────────────────────────────────────────────────────
// Slot days are calendar days (YYYY-MM-DD), worked out in UTC so a day never
// shifts with the reader's time zone.

const MS_DAY = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** getUTCDay() order: Sunday first. */
const BY_JS_DAY: SlotWeekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function parseDay(day: string): number | null {
  if (!DAY.test(String(day))) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) ? time : null;
}

function toDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** Today in the reader's own calendar, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function addDays(day: string, count: number): string {
  const time = parseDay(day);
  return time == null ? day : toDay(time + count * MS_DAY);
}

export function weekdayOf(day: string): SlotWeekday | null {
  const time = parseDay(day);
  return time == null ? null : BY_JS_DAY[new Date(time).getUTCDay()];
}

/** "Tue 1 Dec". */
export function formatSlotDay(day: string): string {
  const time = parseDay(day);
  if (time == null) return "";
  const date = new Date(time);
  const weekday = SLOT_WEEKDAYS.find((entry) => entry.id === BY_JS_DAY[date.getUTCDay()])!.label;
  return `${weekday} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** The day after the last week the slot runs, YYYY-MM-DD. */
export function slotEndsBefore(slot: Pick<OpenSlot, "startsOn" | "repeatWeeks">): string {
  return addDays(slot.startsOn, Math.max(1, Number(slot.repeatWeeks) || 1) * 7);
}

/** Still has a day today or later. */
export function slotIsCurrent(slot: Pick<OpenSlot, "startsOn" | "repeatWeeks">, today: string): boolean {
  return slotEndsBefore(slot) > today;
}

/**
 * The days a slot happens on, from `from` for `days` days (both calendar days).
 * Never before the slot starts or after its last week.
 */
export function slotOccurrences(
  slot: Pick<OpenSlot, "weekdays" | "startsOn" | "repeatWeeks">,
  from: string,
  days: number,
): string[] {
  const start = parseDay(slot.startsOn);
  const first = parseDay(from);
  if (start == null || first == null) return [];
  const end = parseDay(slotEndsBefore(slot))!;
  const wanted = new Set(slot.weekdays || []);
  const out: string[] = [];
  for (let index = 0; index < Math.max(0, days); index += 1) {
    const time = first + index * MS_DAY;
    if (time < start || time >= end) continue;
    if (wanted.has(BY_JS_DAY[new Date(time).getUTCDay()])) out.push(toDay(time));
  }
  return out;
}

/** The next `limit` days a slot happens on, today included. */
export function nextOccurrences(
  slot: Pick<OpenSlot, "weekdays" | "startsOn" | "repeatWeeks">,
  today: string,
  limit = 4,
): string[] {
  return slotOccurrences(slot, today, 7 * 53).slice(0, limit);
}

export type SlotDate = { slot: OpenSlot; day: string };

/** Every published slot's next days, soonest first: the "Book a spot" rows. */
export function upcomingSlotDates(slots: OpenSlot[], today: string, limit = 6): SlotDate[] {
  return slots
    .filter((slot) => slot.status === "published")
    .flatMap((slot) => nextOccurrences(slot, today, limit).map((day) => ({ slot, day })))
    .sort((a, b) => (a.day === b.day ? a.slot.startTime.localeCompare(b.slot.startTime) : a.day.localeCompare(b.day)))
    .slice(0, limit);
}

/**
 * A slot as the public list sends it (GET /api/venue-open-slots): with its
 * venue's name, page, city, picture and place, so Events can show it without
 * loading every venue.
 */
export type ListedOpenSlot = OpenSlot & {
  venueName?: string | null;
  venueSlug?: string | null;
  venueCity?: string | null;
  venueCover?: string | null;
  venueLatitude?: number | string | null;
  venueLongitude?: number | string | null;
};

/** One day a live slot happens on. `key` is the Book a spot sheet's key. */
export type SlotOccurrence<S extends OpenSlot = OpenSlot> = { key: string; slot: S; day: string };

/** The reader's clock, "HH:MM". */
export function localClock(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/**
 * The days live slots happen on, for Events (Tim, 7 Dec: a slot that was
 * Live showed only on the venue page, not in the Events list or cards).
 *
 * Published slots only: drafts and withdrawn slots never show. Each slot's
 * weekly repeat is expanded into its dated days from today, at most
 * `perSlot` of them, soonest first. With `nowTime`, a day that is today and
 * already past the slot's end time is left out.
 */
export function liveSlotOccurrences<S extends OpenSlot>(
  slots: S[],
  today: string,
  options: { perSlot?: number; nowTime?: string | null } = {},
): SlotOccurrence<S>[] {
  const perSlot = Math.max(1, Math.floor(options.perSlot ?? 4));
  const nowTime = options.nowTime ?? null;
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot?.status === "published")
    .flatMap((slot) =>
      nextOccurrences(slot, today, perSlot + 1)
        .filter((day) => !(nowTime && day === today && String(slot.endTime) <= nowTime))
        .slice(0, perSlot)
        .map((day) => ({ key: `${slot.id}|${day}`, slot, day })))
    .sort((a, b) => (a.day === b.day ? a.slot.startTime.localeCompare(b.slot.startTime) : a.day.localeCompare(b.day)));
}

/**
 * Book a slot from outside its venue page: the venue page with the slot and
 * the day, which opens the Book a spot sheet on them.
 */
export function slotBookHref(venueSlug: string, slotId: string, day: string): string {
  return `/v/${encodeURIComponent(venueSlug)}?slot=${encodeURIComponent(slotId)}&date=${encodeURIComponent(day)}`;
}

export type WeekStripDay = { day: string; label: string; spots: number };

/** "Open this week": the next seven days, with the spots opened on each. */
export function weekStrip(slots: OpenSlot[], today: string): WeekStripDay[] {
  const published = slots.filter((slot) => slot.status === "published");
  return Array.from({ length: 7 }, (_, index) => {
    const day = addDays(today, index);
    const weekday = weekdayOf(day);
    const spots = published
      .filter((slot) => slotOccurrences(slot, day, 1).length > 0)
      .reduce((total, slot) => total + (Number(slot.spots) || 0), 0);
    return { day, label: SLOT_WEEKDAYS.find((entry) => entry.id === weekday)?.label ?? "", spots };
  });
}

// ── Words ────────────────────────────────────────────────────────────────────

/** "Tue and Thu", "Mon, Wed and Fri", "Every day". */
export function formatSlotDays(weekdays: string[]): string {
  const labels = SLOT_WEEKDAYS.filter((day) => (weekdays || []).includes(day.id)).map((day) => day.label);
  if (labels.length === 7) return "Every day";
  if (labels.length === 5 && !weekdays.includes("sat") && !weekdays.includes("sun")) return "Mon to Fri";
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export function formatSlotPrice(price: number | string | null | undefined, currency?: string | null): string {
  const value = Number(price ?? 0);
  if (!Number.isFinite(value) || value <= 0) return "Free";
  const code = String(currency || "EUR").toUpperCase();
  const symbol = code === "EUR" ? "€" : code === "GBP" ? "£" : code === "USD" ? "$" : `${code} `;
  return `${symbol}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

/**
 * The price as the card says it: "€12 per person", "€25 per hour", "€80 per
 * slot", the venue's own words for "different", or "Free".
 */
export function formatSlotPriceWithUnit(
  slot: Pick<OpenSlot, "pricePerPerson" | "currency"> & { priceUnit?: string | null; priceNote?: string | null },
): string {
  if (slot.priceUnit === "different") return (slot.priceNote || "").trim() || "Ask the venue";
  const price = formatSlotPrice(slot.pricePerPerson, slot.currency);
  if (price === "Free") return price;
  const unit = SLOT_PRICE_UNITS.find((entry) => entry.id === (slot.priceUnit || "person"));
  return `${price} ${unit?.label ?? "per person"}`;
}

function confirmedTime(slot: Pick<OpenSlot, "confirmedAt" | "updatedAt">): number | null {
  const value = slot.confirmedAt ?? slot.updatedAt ?? null;
  if (!value) return null;
  const time = new Date(value as any).getTime();
  return Number.isFinite(time) ? time : null;
}

/** The day the slot expires unless the venue confirms it again, YYYY-MM-DD. */
export function slotExpiresOn(slot: Pick<OpenSlot, "confirmedAt" | "updatedAt">): string | null {
  const time = confirmedTime(slot);
  return time == null ? null : toDay(time + SLOT_CONFIRM_DAYS * MS_DAY);
}

/** Not confirmed for SLOT_CONFIRM_DAYS: hidden from Events and Match. A slot with no date is kept. */
export function slotIsExpired(slot: Pick<OpenSlot, "confirmedAt" | "updatedAt">, now: Date = new Date()): boolean {
  const time = confirmedTime(slot);
  return time != null && now.getTime() - time > SLOT_CONFIRM_DAYS * MS_DAY;
}

/** "Last updated 3 Dec" for the Schedule. */
export function slotLastUpdated(slot: Pick<OpenSlot, "confirmedAt" | "updatedAt">): string {
  const time = confirmedTime(slot);
  // The reader's own calendar day: late at night a UTC day reads as yesterday.
  return time == null ? "" : `Last updated ${formatSlotDay(localToday(new Date(time)))}`;
}

// ── The week planner (board D7) ──────────────────────────────────────────────

/** The Monday of the week a day falls in, YYYY-MM-DD. */
export function weekStart(day: string): string {
  const weekday = weekdayOf(day);
  const index = weekday ? SLOT_WEEKDAYS.findIndex((entry) => entry.id === weekday) : 0;
  return addDays(day, -Math.max(0, index));
}

/** "4 to 10 Jan", "29 Dec to 4 Jan". */
export function formatWeekRange(monday: string): string {
  const sunday = addDays(monday, 6);
  const [, startMonth, startDay] = monday.split("-").map(Number);
  const [, endMonth, endDay] = sunday.split("-").map(Number);
  return startMonth === endMonth
    ? `${startDay} to ${endDay} ${MONTHS[endMonth - 1]}`
    : `${startDay} ${MONTHS[startMonth - 1]} to ${endDay} ${MONTHS[endMonth - 1]}`;
}

/** "HH:MM" as minutes after midnight. */
export function clockMinutes(clock: string): number {
  const [hours, minutes] = String(clock || "0:0").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

/** Minutes after midnight as "HH:MM", within the day. */
export function minutesClock(total: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(total)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

export type WeekBlock<S extends OpenSlot = OpenSlot> = { key: string; slot: S; day: string };

/** Every day of a week (Mon to Sun) that each slot happens on, drafts included. */
export function slotsInWeek<S extends OpenSlot>(slots: S[], monday: string): WeekBlock<S>[] {
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot.status !== "withdrawn")
    .flatMap((slot) => slotOccurrences(slot, monday, 7).map((day) => ({ key: `${slot.id}|${day}`, slot, day })));
}

/** A slot that happens on one date only: it can be dragged to another day. */
export function slotIsSingleDate(slot: Pick<OpenSlot, "weekdays" | "repeatWeeks">): boolean {
  return (Number(slot.repeatWeeks) || 1) === 1 && (slot.weekdays || []).length === 1;
}

export function formatSlotTime(slot: Pick<OpenSlot, "startTime" | "endTime">): string {
  return `${slot.startTime} to ${slot.endTime}`;
}

/** "Day pass · 09:00 to 18:00 · 4 spots · €12" — the card line on PF4. */
export function slotSummary(slot: Pick<OpenSlot, "title" | "startTime" | "endTime" | "spots" | "pricePerPerson" | "currency">): string {
  const spots = Number(slot.spots) || 0;
  return [
    slot.title.trim(),
    formatSlotTime(slot),
    `${spots} ${spots === 1 ? "spot" : "spots"}`,
    formatSlotPrice(slot.pricePerPerson, slot.currency),
  ].filter(Boolean).join(" · ");
}

/** "Every week for 8 weeks", "Just this week". */
export function formatRepeat(weeks: number): string {
  const count = Math.max(1, Number(weeks) || 1);
  return count === 1 ? "Just one week" : `Every week for ${count} weeks`;
}

export function openToLabel(id: string): string {
  return SLOT_OPEN_TO.find((entry) => entry.id === id)?.label ?? "";
}

/** A slot open to more than bookings: shown to communities and brands too. */
export function slotOpenToCollab(slot: Pick<OpenSlot, "openTo">): boolean {
  return (slot.openTo || []).some((id) => id !== "bookings" && OPEN_TO_IDS.includes(id));
}

/** The collab labels across a venue's slots, without "Only bookings". */
export function collabLabels(slots: Array<Pick<OpenSlot, "openTo" | "status">>): string[] {
  const ids = new Set(slots.filter((slot) => slot.status === "published").flatMap((slot) => slot.openTo || []));
  return SLOT_OPEN_TO.filter((entry) => entry.id !== "bookings" && ids.has(entry.id)).map((entry) => entry.label);
}

/**
 * The message a booking request opens with in the deal room, so the venue sees
 * the day, the time, the people and the price without asking.
 */
export function slotRequestMessage(
  slot: Pick<OpenSlot, "title" | "startTime" | "endTime" | "pricePerPerson" | "currency" | "priceUnit" | "priceNote">,
  day: string,
  people: number,
  note?: string,
): string {
  const count = Math.max(1, Math.floor(Number(people) || 1));
  const price = formatSlotPriceWithUnit(slot);
  const lines = [
    `Booking request: ${slot.title.trim()} on ${formatSlotDay(day)}, ${formatSlotTime(slot)}.`,
    `${count} ${count === 1 ? "person" : "people"} · ${price === "Free" ? "free" : price}.`,
  ];
  if (note && note.trim()) lines.push(note.trim());
  return lines.join("\n");
}
