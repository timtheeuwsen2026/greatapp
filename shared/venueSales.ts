import { venuePricedAddonCents } from "./addonChoices";
import { eventPhase, eventStartsAt, eventTimeZone, formatEventWhen, parseClockTime } from "./eventTime";
/**
 * What has sold for the events at a venue, as the venue needs to see it.
 *
 * Venues were asking the organiser for numbers a minute before the doors
 * opened. Per event this gives the headcount to expect (paid tickets plus free
 * RSVPs and held cards that are still going ahead), how many have checked in,
 * and each add-on the venue has to prepare, with what the venue earns from it.
 * No attendee names: a venue needs quantities, not a guest list.
 */

export type VenueSalesBooking = {
  experienceId: string;
  status: string | null;
  ticketQuantity: number | null;
  attendanceStatus?: string | null;
  cancelledAt?: string | Date | null;
  addonItems?: Array<{ id?: string; name?: string; quantity?: number; venueAmount?: number; total?: number }> | null;
  addonName?: string | null;
  addonQuantity?: number | null;
};

export type VenueSalesEvent = {
  id: string;
  title: string | null;
  slug?: string | null;
  startDate: string | Date | null;
  endDate?: string | Date | null;
  startTime?: string | null;
  endTime?: string | null;
  city?: string | null;
  location?: string | null;
  status: string | null;
  currency?: string | null;
  standingCapacity?: number | null;
  seatedCapacity?: number | null;
  maxParticipants?: number | null;
  venueName?: string | null;
};

export type VenueSalesAddon = { name: string; quantity: number; venueEarned: number };

export type VenueEventSales = {
  experienceId: string;
  slugOrId: string;
  title: string;
  venueName: string | null;
  startDate: string | null;
  /** upcoming, happening now, past, or cancelled (the event, not a booking). */
  timing: "upcoming" | "happening" | "past" | "cancelled";
  /** "Tue 10 Nov 2026, 00:00 – 01:00" in the event's city time (66.21). */
  when: string;
  /**
   * Its own day, start and end ("09:30", "11:30") in the event's city time,
   * for the venue's Schedule. startDate is the stored day (midday UTC), which
   * read in the browser put a 09:30 run at 13:00 or 17:00. Null times: none set.
   */
  at?: { day: string; start: string | null; end: string | null } | null;
  currency: string;
  capacity: number | null;
  /** Tickets paid for. */
  booked: number;
  /** Free RSVPs and held cards that are still going ahead. */
  reserved: number;
  /** booked + reserved: who to expect at the door. */
  expected: number;
  checkedIn: number;
  /** Add-ons on bookings that are going ahead, to prepare. */
  addons: VenueSalesAddon[];
  /** What the venue has earned from add-ons on paid bookings. */
  addonEarned: number;
  /** Coming, secured or paid, with a date (added by the route from the payout). */
  payout?: { stage: "coming" | "secured" | "paid"; date: string | null; label: string } | null;
  /**
   * A time of the venue's own slot (point 122.8, added by the route): the great
   * price paid, Great's fee and what the venue receives (@shared/slotPayout).
   */
  slotMoney?: { paid: number; fee: number; venueAmount: number; addons: number; spots: number; bookings: number } | null;
};

const PAID = new Set(["confirmed", "fully_paid", "deposit_paid"]);
const HELD = new Set(["pending", "deposit_authorized"]);

const cents = (value: number) => Math.round(value * 100) / 100;

function bookingAddons(booking: VenueSalesBooking): Array<{ name: string; quantity: number; venueAmount: number }> {
  const items = Array.isArray(booking.addonItems) ? booking.addonItems : [];
  if (items.length > 0) {
    // The venue's money for a line is its price per unit times the units,
    // the same split the payout makes (venuePricedAddonCents).
    return items.map((item) => ({
      name: (item.name || "Add-on").trim(),
      quantity: Math.max(0, Number(item.quantity) || 0),
      venueAmount: venuePricedAddonCents([item]).venue / 100,
    }));
  }
  // Older bookings kept one add-on in flat columns.
  const quantity = Math.max(0, Number(booking.addonQuantity) || 0);
  return quantity > 0 && booking.addonName ? [{ name: booking.addonName.trim(), quantity, venueAmount: 0 }] : [];
}

/** The event's own day and clock times, as people read them in its city. */
function eventCityTimes(event: VenueSalesEvent): VenueEventSales["at"] {
  const start = eventStartsAt(event);
  if (!start) return null;
  // en-CA writes the day as 2026-12-21.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: eventTimeZone(event), year: "numeric", month: "2-digit", day: "2-digit" }).format(start);
  const clock = (value: string | null | undefined) => {
    const parsed = parseClockTime(value);
    return parsed ? `${String(parsed[0]).padStart(2, "0")}:${String(parsed[1]).padStart(2, "0")}` : null;
  };
  return { day, start: clock(event.startTime), end: clock(event.endTime) };
}

export function summariseVenueSales(
  events: VenueSalesEvent[],
  bookings: VenueSalesBooking[],
  now: Date = new Date(),
): VenueEventSales[] {
  const rows = events.map((event): VenueEventSales => {
    const own = bookings.filter((booking) => booking.experienceId === event.id && !booking.cancelledAt);
    let booked = 0;
    let reserved = 0;
    let checkedIn = 0;
    let addonEarned = 0;
    const addons = new Map<string, VenueSalesAddon>();

    for (const booking of own) {
      const status = booking.status || "";
      const paid = PAID.has(status);
      if (!paid && !HELD.has(status)) continue; // cancelled, refunded, failed
      const tickets = Math.max(0, Number(booking.ticketQuantity) || 0);
      if (paid) booked += tickets;
      else reserved += tickets;
      if (booking.attendanceStatus === "attended") checkedIn += tickets;

      for (const item of bookingAddons(booking)) {
        const entry = addons.get(item.name) || { name: item.name, quantity: 0, venueEarned: 0 };
        entry.quantity += item.quantity;
        if (paid) {
          entry.venueEarned = cents(entry.venueEarned + item.venueAmount);
          addonEarned += item.venueAmount;
        }
        addons.set(item.name, entry);
      }
    }

    const start = event.startDate ? new Date(event.startDate) : null;
    // From its real start and end in its own city (66.21, 66.25d): it was
    // "Upcoming" until the day after, so TEST 3 still said Upcoming afterwards.
    const phase = eventPhase(event, now);
    const timing: VenueEventSales["timing"] = event.status === "cancelled"
      ? "cancelled"
      : phase === "ended" ? "past" : phase === "happening" ? "happening" : "upcoming";
    // The event's own capacity (58.5): TEST 1 showed "3 / 20", the venue's
    // standing room, for an event with 5 spots.
    const capacity = Number(event.maxParticipants || event.standingCapacity || event.seatedCapacity) || null;

    return {
      experienceId: event.id,
      slugOrId: event.slug || event.id,
      title: (event.title || "").trim() || "Untitled event",
      venueName: event.venueName ?? null,
      startDate: start && !Number.isNaN(start.getTime()) ? start.toISOString() : null,
      timing,
      when: formatEventWhen(event),
      at: eventCityTimes(event),
      currency: (event.currency || "eur").toLowerCase(),
      capacity,
      booked,
      reserved,
      expected: booked + reserved,
      checkedIn,
      addons: Array.from(addons.values()).filter((addon) => addon.quantity > 0).sort((a, b) => b.quantity - a.quantity),
      addonEarned: cents(addonEarned),
    };
  });

  // Next event first, then the most recent past ones, cancelled last.
  const rank = { happening: 0, upcoming: 0, past: 1, cancelled: 2 } as const;
  return rows.sort((a, b) => {
    if (rank[a.timing] !== rank[b.timing]) return rank[a.timing] - rank[b.timing];
    const at = a.startDate ? Date.parse(a.startDate) : 0;
    const bt = b.startDate ? Date.parse(b.startDate) : 0;
    return a.timing === "upcoming" || a.timing === "happening" ? at - bt : bt - at;
  });
}
