import { z } from "zod";
import { DEFAULT_TIME_ZONE, formatInZone, zonedTime } from "./eventTime";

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
 * A slot can be split into bookable times (La Huella, 10 Dec): a block of
 * 17:00 to 22:00 with a length of 60 minutes is five times, each with its own
 * spots. Without a length the whole block is one booking.
 *
 * Booking a free time holds a real spot (venue_slot_bookings). A paid or pay
 * what you want time is a real booking paid online (Tim, 11 Dec): the first
 * booking of a time makes a hidden event for it, and the normal checkout runs
 * (server/slotCheckout.ts). Only a price said in words ("different") or per
 * slot is still agreed in a chat. A venue can set a minimum group: people
 * reserve, and pay once the minimum is reached.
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
 * A weekly slot with no end date (point 122.2) lists its dates this many weeks
 * ahead of today, everywhere: Schedule, Events, Swipe, saved slots and the
 * booking checks. Each new day one more date comes into view by itself.
 */
export const SLOT_SERIES_WINDOW_WEEKS = 12;

/** Point 122.4: what happens when a participant cancels. */
export const SLOT_REFUND_POLICIES = [
  { id: "non_refundable", label: "Non-refundable" },
  { id: "flexible", label: "Flexible" },
] as const;
export type SlotRefundPolicy = (typeof SLOT_REFUND_POLICIES)[number]["id"];
/** Flexible: refund if cancelled at least this many hours before, unless the venue says otherwise. */
export const SLOT_REFUND_HOURS_DEFAULT = 24;
export const SLOT_REFUND_HOURS_MAX = 168;
/** Point 122.3: no bookings in the last N hours before the start, at most a week. */
export const SLOT_CUTOFF_HOURS_MAX = 168;
/** Point 122.5: house rules, as long as a short paragraph. */
export const SLOT_HOUSE_RULES_MAX = 1000;
export const SLOT_HOUSE_RULES_EXAMPLE = "e.g. Arrive 10 minutes early. Late arrivals cannot join the class.";
/** What a full time says to participants (point 122.3). */
export const SLOT_SOLD_OUT = "Sold out";
/** Point 122.1: the Great price is never above the walk-in price. */
export const GREAT_ABOVE_WALK_IN = "Your Great price can't be higher than your walk-in price";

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

/**
 * The ticket type of a slot, as in the event builder (Tim, 10 Dec): Paid,
 * Free or Pay what you want. The event builder's "combi" is not offered: a
 * slot's extras come from the venue's own add-on catalog.
 */
export const SLOT_TICKET_TYPES = [
  { id: "paid", label: "Paid" },
  { id: "free", label: "Free" },
  { id: "pwyw", label: "Pay what you want" },
] as const;
export type SlotTicketType = (typeof SLOT_TICKET_TYPES)[number]["id"];

/** The most people a minimum can ask for. */
export const SLOT_MIN_PEOPLE_MAX = 1000;

/** Bookable time lengths offered in the form, in minutes. */
export const SLOT_LENGTH_PRESETS = [30, 60] as const;
export const SLOT_MINUTES_MIN = 10;
export const SLOT_MINUTES_MAX = 12 * 60;

/** An optional extra from the venue's own add-on catalog, as the slot keeps it. */
export type SlotAddon = { id: string; name: string; price: number; currency?: string | null };

/** The one line on what people do: as long as the idea builder's. */
export const SLOT_DESCRIPTION_MAX = 280;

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
  /** Length of each bookable time in minutes. Null: the whole block is one booking. */
  slotMinutes?: number | null;
  /** One line on what people do. Shows on the card. */
  description?: string | null;
  /** The card photo. The card falls back to the venue photo. */
  photoUrl?: string | null;
  /** paid | free | pwyw. Old slots have paid; a paid slot with no price reads as free. */
  ticketType?: string | null;
  addons?: SlotAddon[] | null;
  /** For a future booking-system sync (Aimharder, Momence, Mindbody). */
  externalId?: string | null;
  lastSyncedAt?: string | Date | null;
  /**
   * Minimum group (Tim, 11 Dec): the slot goes ahead once this many people
   * booked; nobody is charged before that. Null: no minimum.
   */
  minPeople?: number | null;
  /** Whether the minimum counts per time or across all times of a day. */
  minScope?: "time" | "day" | null;
  /** Point 122.1: the walk-in price, shown crossed out next to the Great price. Null: none. */
  walkInPrice?: number | string | null;
  /** Point 122.4: non_refundable (default) | flexible. */
  refundPolicy?: string | null;
  /** Flexible: refund if cancelled at least this many hours before the start. */
  refundHours?: number | null;
  /** Point 122.5: the slot's own house rules. Null: the venue's house rules. */
  houseRules?: string | null;
  /** Point 122.3: no bookings in the last N hours before the start. Null: until the start. */
  bookingCutoffHours?: number | null;
  /** Point 122.2: every week with no end date; repeatWeeks is then ignored. */
  repeatForever?: boolean | null;
  /**
   * Dates of the series that differ from it: cancelled, or changed for that
   * date only. The API sends them with the slot; the date helpers below
   * (slotDatesBetween) apply them.
   */
  dateExceptions?: SlotDateException[] | null;
};

/**
 * One date of a weekly slot that differs from the series (venue_open_slot_dates):
 * cancelled by the venue, or changed (time, spots or price) for that date only.
 * A null override keeps the series value.
 */
export type SlotDateException = {
  day: string;
  /** cancelled | changed */
  status: string;
  startTime?: string | null;
  endTime?: string | null;
  spots?: number | null;
  pricePerPerson?: number | string | null;
  reason?: string | null;
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "" and null are "not set"; anything else is read as a number. */
function blankToNull(value: unknown): unknown {
  return value === "" || value === undefined || value === null ? null : value;
}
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
    slotMinutes: z
      .union([
        z.coerce
          .number()
          .int("Minutes is a whole number")
          .min(SLOT_MINUTES_MIN, `Each time is at least ${SLOT_MINUTES_MIN} minutes`)
          .max(SLOT_MINUTES_MAX, "Each time is at most 12 hours"),
        z.null(),
      ])
      .optional()
      .transform((value) => value ?? null),
    description: z
      .string()
      .trim()
      .max(SLOT_DESCRIPTION_MAX, `Keep the line under ${SLOT_DESCRIPTION_MAX} characters`)
      .optional()
      .nullable()
      .transform((value) => (value ? value : null)),
    photoUrl: z
      .string()
      .trim()
      .max(2000)
      .optional()
      .nullable()
      .transform((value) => (value ? value : null))
      .refine((value) => !value || /^(https?:\/\/|\/)/.test(value), "Upload the photo again"),
    /** Missing: worked out from the price (a price is Paid, none is Free). */
    ticketType: z.enum(["paid", "free", "pwyw"]).optional(),
    /** Ids from the venue's add-on catalog. The server takes name and price from the catalog. */
    addonIds: z.array(z.string().min(1).max(100)).max(20).optional().default([]),
    /** Minimum group (Tim, 11 Dec). Empty, 0 or 1 is no minimum. */
    minPeople: z.preprocess(
      (value) => (value === "" || value == null || Number(value) < 2 ? null : value),
      // Null first: a coerced number would read null as 0.
      z.union([
        z.null(),
        z.coerce.number().int("The minimum is a whole number").max(SLOT_MIN_PEOPLE_MAX, `At most ${SLOT_MIN_PEOPLE_MAX} people`),
      ]),
    ).optional().transform((value) => value ?? null),
    /** Whether the minimum counts per time or across all times of a day. */
    minScope: z.enum(["time", "day"]).optional().nullable().transform((value) => value ?? "time"),
    /** Point 122.1: the walk-in price, crossed out next to the Great price. Empty: none. */
    walkInPrice: z.preprocess(
      blankToNull,
      // Null first: a coerced number would read null as 0.
      z.union([z.null(), z.coerce.number().min(0, "The walk-in price can't be below 0").max(100000)]),
    ).optional().transform((value) => (value == null ? null : Math.round(value * 100) / 100)),
    /** Point 122.4: Non-refundable unless the venue picks Flexible. */
    refundPolicy: z.enum(["non_refundable", "flexible"]).optional().nullable().transform((value) => value ?? "non_refundable"),
    /** Flexible: refund if cancelled at least this many hours before the start. */
    refundHours: z.preprocess(
      blankToNull,
      z.union([
        z.null(),
        z.coerce
          .number()
          .int("Hours is a whole number")
          .min(1, `Refund hours are 1 to ${SLOT_REFUND_HOURS_MAX}`)
          .max(SLOT_REFUND_HOURS_MAX, `Refund hours are 1 to ${SLOT_REFUND_HOURS_MAX}`),
      ]),
    ).optional().transform((value) => value ?? null),
    /** Point 122.5: the slot's own house rules. Empty: the venue's house rules. */
    houseRules: z
      .string()
      .trim()
      .max(SLOT_HOUSE_RULES_MAX, `Keep the house rules under ${SLOT_HOUSE_RULES_MAX} characters`)
      .optional()
      .nullable()
      .transform((value) => (value ? value : null)),
    /** Point 122.3: no bookings in the last N hours before the start. Empty or 0: until the start. */
    bookingCutoffHours: z.preprocess(
      blankToNull,
      z.union([
        z.null(),
        z.coerce
          .number()
          .int("Hours is a whole number")
          .min(0, `The booking cut-off is 0 to ${SLOT_CUTOFF_HOURS_MAX} hours`)
          .max(SLOT_CUTOFF_HOURS_MAX, `The booking cut-off is 0 to ${SLOT_CUTOFF_HOURS_MAX} hours`),
      ]),
    ).optional().transform((value) => (value ? value : null)),
    /** Point 122.2: every week with no end date. */
    repeatForever: z.preprocess((value) => value === true || value === "true", z.boolean()).optional().default(false),
  })
  .refine((input) => input.ticketType !== "paid" || input.priceUnit === "different" || (input.pricePerPerson ?? 0) > 0, {
    message: "Add a price, or pick Free",
    path: ["pricePerPerson"],
  })
  .refine((input) => input.ticketType === "free" || input.priceUnit !== "different" || !!input.priceNote, {
    message: "Say in words what you ask for this slot",
    path: ["priceNote"],
  })
  .refine((input) => input.minPeople == null || input.minPeople <= input.spots
    * (input.minScope === "day" ? Math.max(1, slotTimes({ startTime: input.startTime, endTime: input.endTime, slotMinutes: input.slotMinutes }).length) : 1), {
    message: "The minimum can't be more than the spots",
    path: ["minPeople"],
  })
  .refine((input) => input.endTime > input.startTime, {
    message: "The end time has to be after the start time",
    path: ["endTime"],
  })
  .refine((input) => input.slotMinutes == null || input.endTime <= input.startTime
    || input.slotMinutes <= clockMinutes(input.endTime) - clockMinutes(input.startTime), {
    message: "Each time has to fit between from and to",
    path: ["slotMinutes"],
  })
  .refine((input) => input.ticketType === "free" || input.walkInPrice == null || input.pricePerPerson == null
    || input.pricePerPerson <= input.walkInPrice, {
    message: GREAT_ABOVE_WALK_IN,
    path: ["pricePerPerson"],
  })
  .refine((input) => input.ticketType === "free" || input.refundPolicy !== "flexible" || input.refundHours != null, {
    message: "Say how many hours before the start people can cancel for a refund",
    path: ["refundHours"],
  })
  .transform((input) => {
    const ticketType: SlotTicketType = input.ticketType
      ?? ((input.pricePerPerson ?? 0) > 0 || input.priceUnit === "different" ? "paid" : "free");
    // A refund window only means something for Flexible.
    const refundHours = input.refundPolicy === "flexible" ? input.refundHours : null;
    // Free has no price; a free slot is never "different" in words either, and
    // has no walk-in price or refund policy (nothing is paid).
    return ticketType === "free"
      ? {
        ...input,
        ticketType,
        pricePerPerson: null,
        priceUnit: input.priceUnit === "different" ? "person" as const : input.priceUnit,
        priceNote: null,
        walkInPrice: null,
        refundPolicy: "non_refundable" as const,
        refundHours: null,
      }
      : { ...input, ticketType, refundHours };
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

/** The day and clock in a time zone, from the parts Intl gives. */
function zonedParts(now: Date, timeZone: string): { day: string; clock: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, clock: `${parts.hour}:${parts.minute}` };
}

/**
 * Today in the slots' city (Barcelona and Amsterdam share one time zone), as
 * YYYY-MM-DD: the day the server checks a booking by. The reader's own
 * calendar showed a viewer in another time zone times that had begun, or hid
 * ones still open.
 */
export function cityToday(now: Date = new Date(), timeZone: string = DEFAULT_TIME_ZONE): string {
  return zonedParts(now, timeZone).day;
}

/** The clock in the slots' city, "HH:MM", as the server checks a booking. */
export function cityClock(now: Date = new Date(), timeZone: string = DEFAULT_TIME_ZONE): string {
  return zonedParts(now, timeZone).clock;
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

/** The fields the date helpers read: the weekly pattern and the series' own values. */
export type SlotSeries = Pick<OpenSlot, "weekdays" | "startsOn" | "repeatWeeks"> & {
  id?: string;
  startTime?: string;
  endTime?: string;
  spots?: number;
  pricePerPerson?: number | string | null;
  repeatForever?: boolean | null;
  dateExceptions?: SlotDateException[] | null;
};

/**
 * The day after the last date a slot can have, YYYY-MM-DD: the day after its
 * last week, or for a weekly series with no end date (point 122.2) the end of
 * the rolling window, SLOT_SERIES_WINDOW_WEEKS from `today`.
 */
export function slotEndsBefore(slot: Pick<SlotSeries, "startsOn" | "repeatWeeks" | "repeatForever">, today: string = localToday()): string {
  if (slot.repeatForever) return addDays(today, SLOT_SERIES_WINDOW_WEEKS * 7);
  return addDays(slot.startsOn, Math.max(1, Number(slot.repeatWeeks) || 1) * 7);
}

/** Still has a day today or later. */
export function slotIsCurrent(slot: Pick<SlotSeries, "startsOn" | "repeatWeeks" | "repeatForever">, today: string): boolean {
  return slotEndsBefore(slot, today) > today;
}

export type SlotDateStatus = "scheduled" | "changed" | "cancelled";

/** One date of a slot, as every list and booking check sees it. */
export type SlotDated<S extends SlotSeries = OpenSlot> = {
  /** `${slot.id}|${day}`: the Book a spot sheet's key. */
  key: string;
  day: string;
  status: SlotDateStatus;
  /** The slot as it is on this date: the date's own time, spots and price when it was changed. */
  slot: S;
  /** The series as the venue saved it. */
  series: S;
  /** The date's row in venue_open_slot_dates, or null. */
  exception: SlotDateException | null;
};

/** The exception of one day: from `exceptions`, else the ones the slot carries. */
export function slotDateException(
  slot: Pick<SlotSeries, "dateExceptions">,
  day: string,
  exceptions?: SlotDateException[] | null,
): SlotDateException | null {
  const list = exceptions ?? slot.dateExceptions ?? [];
  return (Array.isArray(list) ? list : []).find((entry) => entry && String(entry.day).slice(0, 10) === day) ?? null;
}

/** A changed date's own time, spots and price laid over the series. A cancelled date keeps the series values. */
export function applySlotDate<S extends SlotSeries>(slot: S, exception: SlotDateException | null | undefined): S {
  if (!exception || exception.status !== "changed") return slot;
  return {
    ...slot,
    startTime: exception.startTime || slot.startTime,
    endTime: exception.endTime || slot.endTime,
    spots: exception.spots ?? slot.spots,
    pricePerPerson: exception.pricePerPerson ?? slot.pricePerPerson,
  };
}

/**
 * The from and to of one date of a slot: the date's own times when the venue
 * changed them ("Edit this date", point 122.2), else the series'. `row` is the
 * date's row in venue_open_slot_dates; a changed date that was then cancelled
 * keeps its own times there (applySlotDate leaves a cancelled date as the
 * series, so it can't tell).
 */
export function slotDateTimes(
  slot: { startTime: string; endTime: string },
  row: { startTime?: string | null; endTime?: string | null } | null | undefined,
): { startTime: string; endTime: string } {
  return { startTime: row?.startTime || slot.startTime, endTime: row?.endTime || slot.endTime };
}

/**
 * The slot's dates on days its venue closed (Full day blocked, or busy in its
 * own calendar) left out as cancelled ones are, for the public lists: a card
 * or row never names a day that can't be booked. The venue's own Schedule
 * keeps its real date rows. A date the venue already changed or cancelled
 * keeps its row.
 */
export function withClosedDays<S extends SlotSeries>(slot: S, closedDays: Iterable<string>): S {
  const own = Array.isArray(slot.dateExceptions) ? slot.dateExceptions : [];
  const known = new Set(own.map((entry) => String(entry.day).slice(0, 10)));
  const closed = Array.from(closedDays)
    .filter((day) => !known.has(day))
    .map((day): SlotDateException => ({ day, status: "cancelled", startTime: null, endTime: null, spots: null, pricePerPerson: null, reason: null }));
  return closed.length ? { ...slot, dateExceptions: [...own, ...closed] } : slot;
}

/**
 * THE dates of a slot between two calendar days, both included (point 122.2).
 * Every list and every booking check goes through this:
 *
 *   - the slot's weekdays, never before it starts or after its last week;
 *   - a weekly series with no end date (repeatForever) never after the rolling
 *     window, SLOT_SERIES_WINDOW_WEEKS from `options.today` (default: today);
 *   - each date's exception applied: a changed date carries its own time,
 *     spots and price in `slot`; a cancelled date is left out, or listed with
 *     status "cancelled" when `includeCancelled` (the venue's Schedule).
 *
 * Exceptions come from `options.exceptions`, else from `slot.dateExceptions`
 * (the API sends them with the slot; server/slotDates.ts reads them).
 */
export function slotDatesBetween<S extends SlotSeries>(
  slot: S,
  from: string,
  to: string,
  options: { today?: string; exceptions?: SlotDateException[] | null; includeCancelled?: boolean } = {},
): SlotDated<S>[] {
  const start = parseDay(slot?.startsOn);
  const first = parseDay(from);
  const last = parseDay(to);
  if (start == null || first == null || last == null) return [];
  const end = parseDay(slotEndsBefore(slot, options.today ?? localToday()));
  if (end == null) return [];
  const wanted = new Set(slot.weekdays || []);
  const out: SlotDated<S>[] = [];
  // At most two years of days, whatever is asked.
  const stop = Math.min(last, end - MS_DAY, first + 2 * 366 * MS_DAY);
  for (let time = Math.max(first, start); time <= stop; time += MS_DAY) {
    if (!wanted.has(BY_JS_DAY[new Date(time).getUTCDay()])) continue;
    const day = toDay(time);
    const exception = slotDateException(slot, day, options.exceptions);
    const cancelled = exception?.status === "cancelled";
    if (cancelled && !options.includeCancelled) continue;
    out.push({
      key: `${slot.id ?? ""}|${day}`,
      day,
      status: cancelled ? "cancelled" : exception?.status === "changed" ? "changed" : "scheduled",
      slot: applySlotDate(slot, exception),
      series: slot,
      exception,
    });
  }
  return out;
}

/**
 * The slot as it is on one day: the date's own time, spots and price applied.
 * Null when the slot has no date that day, or the date is cancelled.
 */
export function slotOnDate<S extends SlotSeries>(
  slot: S,
  day: string,
  options: { today?: string; exceptions?: SlotDateException[] | null } = {},
): S | null {
  return slotDatesBetween(slot, day, day, options)[0]?.slot ?? null;
}

/**
 * The days a slot happens on, from `from` for `days` days (both calendar days).
 * Never before the slot starts or after its last week (or the rolling window);
 * cancelled dates left out. See slotDatesBetween.
 */
export function slotOccurrences(slot: SlotSeries, from: string, days: number, today?: string): string[] {
  if (!(days > 0)) return [];
  return slotDatesBetween(slot, from, addDays(from, Math.floor(days) - 1), { today }).map((entry) => entry.day);
}

/** The next `limit` days a slot happens on, today included. */
export function nextOccurrences(slot: SlotSeries, today: string, limit = 4): string[] {
  return nextSlotDates(slot, today, limit).map((entry) => entry.day);
}

/** The next `limit` dates of a slot from `today`, cancelled ones left out. */
export function nextSlotDates<S extends SlotSeries>(slot: S, today: string, limit = 4): SlotDated<S>[] {
  return slotDatesBetween(slot, today, addDays(today, 7 * 53 - 1), { today }).slice(0, Math.max(0, limit));
}

/**
 * The next date of a slot still to come by the reader's clock: today's only
 * while one of its times has not started (a 12:00 class is not "next" at
 * 13:00). With the date's own time when the venue moved it.
 */
export function nextSlotDateFrom<S extends SlotSeries & { startTime: string; endTime: string; slotMinutes?: number | null }>(
  slot: S,
  today: string,
  clock: string,
): SlotDated<S> | null {
  return nextSlotDates(slot, today, 2).find((entry) => entry.day > today || slotTimes(entry.slot).some((time) => time.start > clock)) ?? null;
}

export type SlotDate = { slot: OpenSlot; day: string };

/**
 * Every published slot's next days, soonest first: the "Book a spot" rows.
 * Each with the date's own time. With `nowTime` (the clock on `today`), only
 * dates with a time that can still be booked: one that has not begun and is
 * not past the booking cut-off (122.3), as the booking itself is checked.
 */
export function upcomingSlotDates(slots: OpenSlot[], today: string, limit = 6, nowTime: string | null = null): SlotDate[] {
  const bookable = (slot: OpenSlot, day: string) =>
    !nowTime || slotTimes(slot).some((time) => slotTimeOpenAt(slot, day, time.start, today, nowTime));
  // A cut-off can close dates up to a week ahead: look that much further.
  const spare = (slot: OpenSlot) => limit + 1 + Math.ceil(slotCutoffHours(slot) / 24) * Math.max(1, (slot.weekdays || []).length);
  return slots
    .filter((slot) => slot.status === "published")
    .flatMap((slot) =>
      nextSlotDates(slot, today, nowTime ? spare(slot) : limit)
        .filter((entry) => bookable(entry.slot, entry.day))
        .slice(0, limit)
        .map((entry) => ({ slot: entry.slot, day: entry.day })))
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
  /** The venue's own house rules: the slot's when it has none (point 122.5). */
  venueHouseRules?: string | null;
  /** People booked per slotTimeKey (day|start), from today. */
  booked?: Record<string, number> | null;
};

/**
 * One day a live slot happens on. `key` is the Book a spot sheet's key.
 * `slot` is the slot as it is on that day (a changed date's own time, spots
 * and price).
 */
export type SlotOccurrence<S extends OpenSlot = OpenSlot> = { key: string; slot: S; day: string };

/** The reader's clock, "HH:MM". */
export function localClock(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/**
 * Whether a time can still be booked by the reader's calendar and clock: it
 * starts more than the slot's booking cut-off from now (point 122.3). Without
 * a cut-off, until it starts.
 */
export function slotTimeOpenAt(
  slot: { bookingCutoffHours?: number | null },
  day: string,
  start: string,
  today: string,
  nowTime: string,
): boolean {
  const days = Math.round(((parseDay(day) ?? 0) - (parseDay(today) ?? 0)) / MS_DAY);
  const minutesAhead = days * 24 * 60 + clockMinutes(start) - clockMinutes(nowTime);
  return minutesAhead > slotCutoffHours(slot) * 60;
}

/**
 * The days live slots happen on, for Events (Tim, 7 Dec: a slot that was
 * Live showed only on the venue page, not in the Events list or cards).
 *
 * Published slots only: drafts and withdrawn slots never show. Each slot's
 * weekly repeat is expanded into its dated days from today, at most
 * `perSlot` of them, soonest first; a cancelled date never shows, a changed
 * one with its own time, spots and price. With `nowTime`, a day that is today
 * and already past the slot's end time is left out, and so is a date whose
 * every time is past the booking cut-off (point 122.3).
 */
export function liveSlotOccurrences<S extends OpenSlot>(
  slots: S[],
  today: string,
  options: { perSlot?: number; nowTime?: string | null } = {},
): SlotOccurrence<S>[] {
  const perSlot = Math.max(1, Math.floor(options.perSlot ?? 4));
  const nowTime = options.nowTime ?? null;
  // A cut-off can close dates up to a week ahead: look that much further.
  const spare = (slot: S) => perSlot + 1 + Math.ceil(slotCutoffHours(slot) / 24) * Math.max(1, (slot.weekdays || []).length);
  const stillOpen = (slot: S, day: string) => {
    if (!nowTime) return true;
    if (day === today && String(slot.endTime) <= nowTime) return false;
    if (!slotCutoffHours(slot)) return true;
    return slotTimes(slot).some((time) => slotTimeOpenAt(slot, day, time.start, today, nowTime));
  };
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot?.status === "published")
    .flatMap((slot) =>
      nextSlotDates(slot, today, spare(slot))
        .filter((entry) => stillOpen(entry.slot, entry.day))
        .slice(0, perSlot)
        .map((entry) => ({ key: entry.key, slot: entry.slot, day: entry.day })))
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

/** "Open this week": the next seven days, with the spots opened on each (a changed date's own spots). */
export function weekStrip(slots: OpenSlot[], today: string): WeekStripDay[] {
  const published = slots.filter((slot) => slot.status === "published");
  return Array.from({ length: 7 }, (_, index) => {
    const day = addDays(today, index);
    const weekday = weekdayOf(day);
    const spots = published
      .map((slot) => slotOnDate(slot, day, { today }))
      .reduce((total, slot) => total + (Number(slot?.spots) || 0), 0);
    return { day, label: SLOT_WEEKDAYS.find((entry) => entry.id === weekday)?.label ?? "", spots };
  });
}

// ── Booking cut-off (point 122.3) ───────────────────────────────────────────

/** The slot's booking cut-off in hours; 0 when bookings stay open until the start. */
export function slotCutoffHours(slot: { bookingCutoffHours?: number | null } | null | undefined): number {
  const hours = Math.floor(Number(slot?.bookingCutoffHours) || 0);
  return hours > 0 ? Math.min(hours, SLOT_CUTOFF_HOURS_MAX) : 0;
}

/** "Bookings close 2 hours before the start", or null without a cut-off. */
export function slotCutoffLine(slot: { bookingCutoffHours?: number | null } | null | undefined): string | null {
  const hours = slotCutoffHours(slot);
  if (!hours) return null;
  return `Bookings close ${hours} ${hours === 1 ? "hour" : "hours"} before the start`;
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
  slot: Pick<OpenSlot, "pricePerPerson" | "currency"> & { priceUnit?: string | null; priceNote?: string | null; ticketType?: string | null },
): string {
  if (slot.ticketType === "free") return "Free";
  if (slot.ticketType === "pwyw") return "Pay what you want";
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

type ConfirmFields = Pick<OpenSlot, "confirmedAt" | "updatedAt"> & Partial<Pick<OpenSlot,
  "repeatForever" | "repeatWeeks" | "weekdays" | "pricePerPerson" | "ticketType" | "priceUnit">>;

/**
 * Whether the slot expires when the venue does not confirm it (79a(13)). A
 * weekly series with no end date, or a weekly series people pay for online,
 * does not (point 122.2: every future date appears by itself): the venue chose
 * every week, and hears of each booking.
 */
export function slotNeedsConfirming(slot: ConfirmFields): boolean {
  if (slot.repeatForever) return false;
  const weekly = (Number(slot.repeatWeeks) || 1) > 1;
  if (weekly && slotPaysOnline({ pricePerPerson: slot.pricePerPerson ?? null, ticketType: slot.ticketType, priceUnit: slot.priceUnit })) return false;
  return true;
}

/** The day the slot expires unless the venue confirms it again, YYYY-MM-DD. Null: it does not expire. */
export function slotExpiresOn(slot: ConfirmFields): string | null {
  if (!slotNeedsConfirming(slot)) return null;
  const time = confirmedTime(slot);
  return time == null ? null : toDay(time + SLOT_CONFIRM_DAYS * MS_DAY);
}

/** Not confirmed for SLOT_CONFIRM_DAYS: hidden from Events and Match. A slot with no date is kept, and so is a weekly paid or no-end series. */
export function slotIsExpired(slot: ConfirmFields, now: Date = new Date()): boolean {
  if (!slotNeedsConfirming(slot)) return false;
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

/**
 * A block in the week planner: one date of a slot. `slot` is the slot as it is
 * on that date (a changed date's own time, spots and price), `series` the slot
 * as saved, and `status` says whether the date was changed or cancelled.
 */
export type WeekBlock<S extends OpenSlot = OpenSlot> = { key: string; slot: S; day: string; status: SlotDateStatus; series: S };

/**
 * Every day of a week (Mon to Sun) that each slot happens on, drafts included.
 * Cancelled dates are kept with status "cancelled": the venue sees them.
 */
export function slotsInWeek<S extends OpenSlot>(slots: S[], monday: string, today: string = localToday()): WeekBlock<S>[] {
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot.status !== "withdrawn")
    .flatMap((slot) => slotDatesBetween(slot, monday, addDays(monday, 6), { today, includeCancelled: true })
      .map((entry) => ({ key: entry.key, slot: entry.slot, day: entry.day, status: entry.status, series: slot })));
}

/** A slot that happens on one date only: it can be dragged to another day. */
export function slotIsSingleDate(slot: Pick<OpenSlot, "weekdays" | "repeatWeeks"> & { repeatForever?: boolean | null }): boolean {
  return !slot.repeatForever && (Number(slot.repeatWeeks) || 1) === 1 && (slot.weekdays || []).length === 1;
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

/** "Every week for 8 weeks", "Just one week", "Every week, no end date". */
export function formatRepeat(weeks: number, forever = false): string {
  if (forever) return "Every week, no end date";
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
  slot: Pick<OpenSlot, "title" | "startTime" | "endTime" | "pricePerPerson" | "currency" | "priceUnit" | "priceNote" | "ticketType">,
  day: string,
  people: number,
  note?: string,
  time?: { start: string; end: string } | null,
): string {
  const count = Math.max(1, Math.floor(Number(people) || 1));
  const price = formatSlotPriceWithUnit(slot);
  const when = time ? `${time.start} to ${time.end}` : formatSlotTime(slot);
  const lines = [
    `Booking request: ${slot.title.trim()} on ${formatSlotDay(day)}, ${when}.`,
    `${count} ${count === 1 ? "person" : "people"} · ${price === "Free" ? "free" : price}.`,
  ];
  if (note && note.trim()) lines.push(note.trim());
  return lines.join("\n");
}

// ── Bookable times (La Huella, 10 Dec) ──────────────────────────────────────

export type SlotTime = { start: string; end: string };

/**
 * The times people book in a slot. With a length (slot_minutes) the block is
 * cut into times of that length from its start: 17:00 to 22:00 by 60 minutes
 * is 17:00, 18:00, 19:00, 20:00 and 21:00. A last piece shorter than the
 * length is left out. Without a length the whole block is one time.
 */
export function slotTimes(slot: Pick<OpenSlot, "startTime" | "endTime"> & { slotMinutes?: number | null }): SlotTime[] {
  const from = clockMinutes(slot.startTime);
  const to = clockMinutes(slot.endTime);
  if (!(to > from)) return [];
  const length = Math.floor(Number(slot.slotMinutes) || 0);
  if (length < SLOT_MINUTES_MIN) return [{ start: slot.startTime, end: slot.endTime }];
  const out: SlotTime[] = [];
  for (let start = from; start + length <= to && out.length < 200; start += length) {
    out.push({ start: minutesClock(start), end: minutesClock(start + length) });
  }
  return out;
}

/** "Every 30 min", "Every hour", "Every 1 h 30 min"; null for one booking. */
export function formatSlotLength(minutes: number | null | undefined): string | null {
  const total = Math.floor(Number(minutes) || 0);
  if (total < SLOT_MINUTES_MIN) return null;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `Every ${rest} min`;
  if (rest) return `Every ${hours} h ${rest} min`;
  return hours === 1 ? "Every hour" : `Every ${hours} hours`;
}

/** The ticket type, with old slots read from their price. */
export function slotTicketType(slot: Pick<OpenSlot, "pricePerPerson"> & { ticketType?: string | null; priceUnit?: string | null }): SlotTicketType {
  if (slot.ticketType === "free" || slot.ticketType === "pwyw") return slot.ticketType;
  if (slot.priceUnit === "different") return "paid";
  return Number(slot.pricePerPerson ?? 0) > 0 ? "paid" : "free";
}

/** A free slot: booking a time holds a spot right away. */
export function slotIsFree(slot: Pick<OpenSlot, "pricePerPerson"> & { ticketType?: string | null; priceUnit?: string | null }): boolean {
  return slotTicketType(slot) === "free";
}

/** The key bookings are counted under: one day and one start time of a slot. */
export function slotTimeKey(day: string, start: string): string {
  return `${day}|${start}`;
}

export type SlotTimeSpots = SlotTime & { spots: number; booked: number; left: number; full: boolean };

/** Each time of a slot on a day, with its own spots left. `booked` is people per slotTimeKey. */
export function slotTimesWithSpots(
  slot: Pick<OpenSlot, "startTime" | "endTime" | "spots"> & { slotMinutes?: number | null },
  day: string,
  booked: Record<string, number> = {},
): SlotTimeSpots[] {
  const spots = Math.max(0, Number(slot.spots) || 0);
  return slotTimes(slot).map((time) => {
    const taken = Math.max(0, Number(booked[slotTimeKey(day, time.start)]) || 0);
    const left = Math.max(0, spots - taken);
    return { ...time, spots, booked: taken, left, full: left <= 0 };
  });
}

/** "3 left", "1 left", "Sold out". */
export function formatSpotsLeft(left: number): string {
  return left <= 0 ? SLOT_SOLD_OUT : `${left} left`;
}

/**
 * Why a slot time can't take this many people, as booking it, starting its
 * checkout and paying for it all say: "This time is sold out. Pick another
 * one." or "Only 2 spots left at this time".
 */
export function slotTimeFullMessage(left: number): string {
  return left <= 0
    ? `This time is ${SLOT_SOLD_OUT.toLowerCase()}. Pick another one.`
    : `Only ${left} ${left === 1 ? "spot" : "spots"} left at this time`;
}

// ── Edit this date (point 122.2) ────────────────────────────────────────────

/** "Edit this date": the date's own time, spots and Great price. */
export const slotDateChangeSchema = z.object({
  startTime: z.string().regex(TIME, "Choose a start time"),
  endTime: z.string().regex(TIME, "Choose an end time"),
  spots: z.coerce.number().int("Spots is a whole number").min(1, "At least 1 spot").max(1000, "At most 1000 spots"),
  pricePerPerson: z.preprocess(
    blankToNull,
    z.union([z.null(), z.coerce.number().min(0, "The price can't be below 0").max(100000)]),
  ).optional().transform((value) => (value == null ? null : Math.round(value * 100) / 100)),
});

export type SlotDateOverrides = { startTime: string | null; endTime: string | null; spots: number | null; pricePerPerson: number | null };

type DateChangeSeries = Pick<OpenSlot, "startTime" | "endTime" | "spots" | "pricePerPerson"> & {
  slotMinutes?: number | null;
  ticketType?: string | null;
  priceUnit?: string | null;
  walkInPrice?: number | string | null;
  minPeople?: number | null;
  minScope?: string | null;
};

/**
 * What "Edit this date" stores: only what differs from the series (null keeps
 * the series value, so a later change of the series still reaches it), or the
 * problem in the venue's words. `same` when the date is the series again.
 * Fields left out of `input` keep the date's current value (`current`).
 */
export function slotDateOverrides(
  series: DateChangeSeries,
  input: unknown,
  current: Partial<Pick<OpenSlot, "startTime" | "endTime" | "spots" | "pricePerPerson">> = {},
): { ok: true; overrides: SlotDateOverrides; same: boolean } | { ok: false; message: string } {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = (key: "startTime" | "endTime" | "spots" | "pricePerPerson") =>
    body[key] !== undefined ? body[key] : current[key] !== undefined ? current[key] : series[key];
  const parsed = slotDateChangeSchema.safeParse({
    startTime: pick("startTime"),
    endTime: pick("endTime"),
    spots: pick("spots"),
    pricePerPerson: pick("pricePerPerson"),
  });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message || "Check the date's details" };
  const value = parsed.data;
  if (!(value.endTime > value.startTime)) return { ok: false, message: "The end time has to be after the start time" };
  const minutes = Number(series.slotMinutes) || 0;
  if (minutes >= SLOT_MINUTES_MIN && minutes > clockMinutes(value.endTime) - clockMinutes(value.startTime)) {
    return { ok: false, message: "Each time has to fit between from and to" };
  }
  const type = slotTicketType(series);
  // The price is the series' own for a free slot or a price in words.
  const priced = type !== "free" && series.priceUnit !== "different";
  const price = priced ? value.pricePerPerson : null;
  if (priced && type === "paid" && !((price ?? 0) > 0)) return { ok: false, message: "Add a price for this date" };
  const walkIn = series.walkInPrice == null || series.walkInPrice === "" ? null : Number(series.walkInPrice);
  if (priced && price != null && walkIn != null && Number.isFinite(walkIn) && price > walkIn) {
    return { ok: false, message: GREAT_ABOVE_WALK_IN };
  }
  const minimum = slotMinimum(series);
  if (minimum && slotMinScope(series) !== "day" && minimum > value.spots) {
    return { ok: false, message: "The minimum can't be more than the spots" };
  }
  const seriesPrice = series.pricePerPerson == null ? null : Math.round(Number(series.pricePerPerson) * 100) / 100;
  const overrides: SlotDateOverrides = {
    startTime: value.startTime !== series.startTime ? value.startTime : null,
    endTime: value.endTime !== series.endTime ? value.endTime : null,
    spots: value.spots !== Number(series.spots) ? value.spots : null,
    pricePerPerson: priced && price != null && price !== seriesPrice ? price : null,
  };
  const same = Object.values(overrides).every((entry) => entry == null);
  return { ok: true, overrides, same };
}

/**
 * Where a booked time goes when its date's time changes (point 122.2). A slot
 * that is one booking keeps its one time, whatever its new start and end. A
 * slot cut into times moves each time by as much as the start moved. Null:
 * the time no longer fits in the date.
 */
export function moveSlotTime(
  before: Pick<OpenSlot, "startTime" | "endTime"> & { slotMinutes?: number | null },
  after: Pick<OpenSlot, "startTime" | "endTime"> & { slotMinutes?: number | null },
  start: string,
): SlotTime | null {
  const times = slotTimes(after);
  if (Math.floor(Number(after.slotMinutes) || 0) < SLOT_MINUTES_MIN) return times[0] ?? null;
  const moved = minutesClock(clockMinutes(start) + clockMinutes(after.startTime) - clockMinutes(before.startTime));
  return times.find((time) => time.start === moved) ?? null;
}

// ── Overlaps (Tim, 9 Dec: a new slot seemed to replace an old one) ──────────

function timesOverlap(a: Pick<OpenSlot, "startTime" | "endTime">, b: Pick<OpenSlot, "startTime" | "endTime">): boolean {
  return a.startTime < b.endTime && b.startTime < a.endTime;
}

export type SlotOverlap<S extends OpenSlot = OpenSlot> = { slot: S; day: string };

/**
 * Other slots of the same venue whose time overlaps the candidate's on a day
 * both happen on. Withdrawn slots and `exceptId` (the slot being edited) are
 * left out. Each overlapping slot is listed once, with the first such day.
 */
export function overlappingSlots<S extends OpenSlot>(
  candidate: Pick<OpenSlot, "venueId" | "weekdays" | "startsOn" | "repeatWeeks" | "startTime" | "endTime"> & { repeatForever?: boolean | null },
  slots: S[],
  exceptId?: string | null,
): SlotOverlap<S>[] {
  // A series with no end date is checked over its rolling window.
  const span = (candidate.repeatForever ? SLOT_SERIES_WINDOW_WEEKS : Math.max(1, Number(candidate.repeatWeeks) || 1)) * 7;
  const today = candidate.startsOn > localToday() ? candidate.startsOn : localToday();
  const days = new Set(slotOccurrences(candidate, candidate.startsOn, span, today));
  if (!days.size) return [];
  const out: SlotOverlap<S>[] = [];
  for (const slot of Array.isArray(slots) ? slots : []) {
    if (!slot || slot.id === exceptId || slot.status === "withdrawn" || slot.venueId !== candidate.venueId) continue;
    // Each date with its own time: a date changed to another time may no longer overlap.
    const shared = slotDatesBetween(slot, candidate.startsOn, addDays(candidate.startsOn, span - 1), { today })
      .find((entry) => days.has(entry.day) && timesOverlap(candidate, entry.slot));
    if (shared) out.push({ slot, day: shared.day });
  }
  return out.sort((a, b) => (a.day === b.day ? a.slot.startTime.localeCompare(b.slot.startTime) : a.day.localeCompare(b.day)));
}

/**
 * Lanes for the blocks of one day in the week planner, so blocks that overlap
 * sit side by side instead of one covering the other. Per key: its lane and
 * the number of lanes in its group of overlapping blocks.
 */
export function dayLanes(blocks: Array<{ key: string; startTime: string; endTime: string }>): Record<string, { lane: number; lanes: number }> {
  const sorted = blocks.slice().sort((a, b) => a.startTime.localeCompare(b.startTime) || b.endTime.localeCompare(a.endTime));
  const out: Record<string, { lane: number; lanes: number }> = {};
  let group: Array<{ key: string; lane: number }> = [];
  let laneEnds: string[] = [];
  let groupEnd = "";
  const close = () => {
    for (const entry of group) out[entry.key] = { lane: entry.lane, lanes: Math.max(1, laneEnds.length) };
    group = [];
    laneEnds = [];
  };
  for (const block of sorted) {
    if (group.length && block.startTime >= groupEnd) close();
    let lane = laneEnds.findIndex((end) => end <= block.startTime);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(block.endTime);
    } else {
      laneEnds[lane] = block.endTime;
    }
    group.push({ key: block.key, lane });
    groupEnd = group.length === 1 || block.endTime > groupEnd ? block.endTime : groupEnd;
  }
  close();
  return out;
}

/**
 * The first start time on a day, from `preferred`, where a block of `length`
 * minutes overlaps none of the given slots: a new slot does not land on top of
 * one that is already there. Null when the day has no room before `latestEnd`.
 */
export function firstFreeStart(
  daySlots: Array<Pick<OpenSlot, "startTime" | "endTime">>,
  preferred: string,
  length: number,
  latestEnd = "23:00",
): string | null {
  let start = clockMinutes(preferred);
  const last = clockMinutes(latestEnd);
  const sorted = daySlots.slice().sort((a, b) => a.startTime.localeCompare(b.startTime));
  for (let guard = 0; guard < 100; guard += 1) {
    if (start + length > last) return null;
    const candidate = { startTime: minutesClock(start), endTime: minutesClock(start + length) };
    const hit = sorted.find((slot) => timesOverlap(candidate, slot));
    if (!hit) return candidate.startTime;
    start = clockMinutes(hit.endTime);
  }
  return null;
}

export type SlotMinimumProgress = { count: number; minimum: number; met: boolean; label: string };

/**
 * "2 of 4 needed" (Tim, 11 Dec). Counts the people booked for one time, or for
 * the whole day when the slot's minimum counts per day. Without a time, a
 * per-time minimum shows the day's fullest time, the one closest to going
 * ahead. Null when the slot has no minimum.
 */
export function slotMinimumProgress(
  slot: { minPeople?: number | null; minScope?: string | null },
  booked: Record<string, number> | null | undefined,
  day: string,
  start?: string | null,
): SlotMinimumProgress | null {
  const minimum = Math.floor(Number(slot.minPeople) || 0);
  if (minimum < 2) return null;
  const counts = booked ?? {};
  const ofDay = Object.entries(counts)
    .filter(([key]) => key.startsWith(`${day}|`))
    .map(([, people]) => Math.max(0, Number(people) || 0));
  const count = slot.minScope === "day"
    ? ofDay.reduce((sum, people) => sum + people, 0)
    : start
      ? Math.max(0, Number(counts[slotTimeKey(day, start)]) || 0)
      : Math.max(0, ...ofDay);
  const met = count >= minimum;
  return { count, minimum, met, label: met ? "Going ahead" : `${count} of ${minimum} needed` };
}

// ── Minimum group and paying online (Tim, 11 Dec; point 90) ─────────────────

export const SLOT_MIN_SCOPES = [
  { id: "time", label: "Per time" },
  { id: "day", label: "Per day" },
] as const;
export type SlotMinScope = (typeof SLOT_MIN_SCOPES)[number]["id"];

/**
 * The minimum has to be reached this many hours before the time starts (for a
 * minimum per day: before the day's first time). Until then nobody pays; at
 * that moment the slot goes ahead or is called off, and people still have a
 * few hours' notice.
 */
export const SLOT_MIN_DEADLINE_HOURS = 3;

/**
 * A hold on a card lasts about 7 days. A paid time with a minimum opens for
 * booking this many days before its deadline, so a hold never runs out before
 * the slot is decided. Times without a minimum, and free times, open as before.
 */
export const SLOT_HOLD_DAYS = 6;

const MS_HOUR = 60 * 60 * 1000;

/** The slot's minimum group, or null when it has none (under 2 is none). */
export function slotMinimum(slot: { minPeople?: number | null }): number | null {
  const minimum = Math.floor(Number(slot?.minPeople) || 0);
  return minimum >= 2 ? minimum : null;
}

export function slotMinScope(slot: { minScope?: string | null }): SlotMinScope {
  return slot?.minScope === "day" ? "day" : "time";
}

/**
 * The start of the group a time belongs to: the time itself, or the slot's
 * first time of the day when the minimum counts per day.
 */
export function slotGroupStart(slot: Pick<OpenSlot, "startTime"> & { minScope?: string | null }, start: string): string {
  return slotMinScope(slot) === "day" ? slot.startTime : start;
}

/** The key one group is counted under: "YYYY-MM-DD|HH:MM", or "YYYY-MM-DD|day" per day. */
export function slotGroupKey(slot: { minScope?: string | null }, day: string, start: string): string {
  return slotMinScope(slot) === "day" ? `${day}|day` : slotTimeKey(day, start);
}

/** When a time starts, as a moment, in the venue's city (Barcelona unless said). */
export function slotStartsAt(day: string, start: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  const [year, month, date] = day.split("-").map(Number);
  const [hours, minutes] = start.split(":").map(Number);
  return zonedTime({ year, month, day: date }, hours || 0, minutes || 0, timeZone);
}

/**
 * The moment the minimum must be reached for this time: SLOT_MIN_DEADLINE_HOURS
 * before the group starts. Null when the slot has no minimum.
 */
export function slotMinimumDeadline(
  slot: Pick<OpenSlot, "startTime"> & { minPeople?: number | null; minScope?: string | null },
  day: string,
  start: string,
  timeZone: string = DEFAULT_TIME_ZONE,
): Date | null {
  if (!slotMinimum(slot)) return null;
  return new Date(slotStartsAt(day, slotGroupStart(slot, start), timeZone).getTime() - SLOT_MIN_DEADLINE_HOURS * MS_HOUR);
}

/**
 * From when a time can be booked. Only a paid time with a minimum waits: it
 * opens SLOT_HOLD_DAYS before its deadline, because the card is held until
 * then. Null: it can be booked now.
 */
export function slotBookingOpensAt(
  slot: Pick<OpenSlot, "startTime" | "pricePerPerson"> & { minPeople?: number | null; minScope?: string | null; ticketType?: string | null; priceUnit?: string | null },
  day: string,
  start: string,
  timeZone: string = DEFAULT_TIME_ZONE,
): Date | null {
  if (slotIsFree(slot)) return null;
  const deadline = slotMinimumDeadline(slot, day, start, timeZone);
  return deadline ? new Date(deadline.getTime() - SLOT_HOLD_DAYS * 24 * MS_HOUR) : null;
}

/**
 * A paid or pay what you want time is booked and paid online. A price said in
 * words ("different") or per slot (one price for the whole time, whoever
 * comes) is still agreed with the venue in a chat.
 */
export function slotPaysOnline(slot: Pick<OpenSlot, "pricePerPerson"> & { ticketType?: string | null; priceUnit?: string | null }): boolean {
  const type = slotTicketType(slot);
  if (type === "free") return false;
  if (type === "pwyw") return true;
  if (slot.priceUnit === "different" || slot.priceUnit === "slot") return false;
  return Number(slot.pricePerPerson ?? 0) > 0;
}

/**
 * What one person pays for one time, before add-ons: the price per person, or
 * per hour times the length of the time. For pay what you want it is the
 * suggested amount (0 when the venue suggested none).
 */
export function slotUnitPrice(
  slot: Pick<OpenSlot, "pricePerPerson" | "startTime" | "endTime"> & { priceUnit?: string | null; slotMinutes?: number | null },
): number {
  const price = Number(slot.pricePerPerson ?? 0);
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (slot.priceUnit === "hour") {
    const length = Number(slot.slotMinutes) > 0 ? Number(slot.slotMinutes) : clockMinutes(slot.endTime) - clockMinutes(slot.startTime);
    return length > 0 ? Math.round(price * (length / 60) * 100) / 100 : 0;
  }
  return Math.round(price * 100) / 100;
}

/**
 * What a person is told when they reserve a paid time that needs a minimum:
 * "Your card is held, not charged. You pay once 4 people are in, by Mon 14
 * Dec, 07:00. If not, the hold is released and you pay nothing."
 */
export function slotHoldLine(minimum: number | null | undefined, deadline: Date | string | null | undefined): string {
  const people = Math.max(2, Math.floor(Number(minimum) || 2));
  const parsed = deadline ? new Date(deadline) : null;
  const by = parsed && !Number.isNaN(parsed.getTime()) ? `, by ${formatInZone(parsed, DEFAULT_TIME_ZONE, { year: false })}` : "";
  return `Your card is held, not charged. You pay once ${people} people are in${by}. If not, the hold is released and you pay nothing.`;
}

/** "Opens for booking Tue 8 Dec, 07:00". */
export function slotOpensLine(opensAt: Date | string): string {
  return `Opens for booking ${formatInZone(opensAt, DEFAULT_TIME_ZONE, { year: false })}`;
}

/**
 * What Book does, in a line, for a slot card (SW1b): free holds a spot, paid
 * with a minimum pays later, paid pays now, a price in words is a request.
 */
export function slotBookingLine(
  slot: Pick<OpenSlot, "pricePerPerson"> & { ticketType?: string | null; priceUnit?: string | null; minPeople?: number | null },
  venueName?: string | null,
): string {
  if (slotIsFree(slot)) return slotMinimum(slot) ? "Reserve a time. It goes ahead once enough people are in." : "Pick a time and your spot is held.";
  if (!slotPaysOnline(slot)) return `Send a request and ${venueName || "the venue"} confirms it in a chat. Nothing is charged now.`;
  return slotMinimum(slot) ? "Pick your hour. Nothing is charged until the minimum is reached." : "Pick your hour and pay to book.";
}

/**
 * What a slot row says about one day (venue page, Saved in Plan): the spots
 * left and, with a minimum, how many are in. "3 left · 2 of 4 needed",
 * "4 times · 31 spots left", "Sold out".
 */
export function slotDaySummary(slot: OpenSlot & { booked?: Record<string, number> | null }, day: string, start?: string | null): string {
  const booked = slot.booked || {};
  const all = slotTimesWithSpots(slot, day, booked);
  const times = start ? all.filter((time) => time.start === start) : all;
  const left = times.reduce((sum, time) => sum + time.left, 0);
  const spots = !times.length
    ? ""
    : left <= 0
      ? SLOT_SOLD_OUT
      : times.length > 1
        ? `${times.length} times · ${left} spots left`
        : formatSpotsLeft(left);
  const minimum = slotMinimumProgress(slot, booked, day, start ?? null);
  return [spots, minimum?.label ?? null].filter(Boolean).join(" · ");
}

/**
 * The page name of a slot time's hidden event: "slot-2026-12-14-1700-ab12cd34".
 * The venue's Schedule shows those as the slot itself, not as organisers' events.
 */
export function slotEventSlug(day: string, start: string, suffix: string): string {
  return `slot-${day}-${start.replace(":", "")}-${suffix}`;
}

export function isSlotEventSlug(slug: string | null | undefined): boolean {
  return /^slot-\d{4}-\d{2}-\d{2}-\d{4}-/.test(String(slug || ""));
}
