import { Link } from "wouter";
import { activityById, currentCategory, eventCategoryLabel, type EventCategoryId } from "@shared/eventCategories";
import { eventStartsAt, eventTimeZone, formatInZone, parseClockTime } from "@shared/eventTime";
import { formatSlotDay, formatSlotTime, formatSpotsLeft, slotBookHref, slotIsFree, slotTicketType, slotTimesWithSpots, type ListedOpenSlot, slotBookingLine, slotDaySummary, SLOT_SOLD_OUT } from "@shared/venueOpenSlots";
import { formatSeriesDays, slotPriceView, type SlotExtras } from "@shared/slotCards";
import { GoingBadge } from "./GoingBadge";
import { SlotPrice } from "./SlotPrice";
import { CoverImage } from "@/components/CoverImage";

/**
 * Small pieces the Events page (board U2f) and its Cards view share: the
 * colour of a category, the day an event is on, its price and its place.
 */

/** One soft colour per category group, as on the board. */
export const GROUP_TONE: Record<EventCategoryId, { text: string; soft: string; block: string }> = {
  move: { text: "text-emerald-700", soft: "bg-emerald-50 dark:bg-emerald-950/40", block: "bg-emerald-200" },
  recover: { text: "text-indigo-700", soft: "bg-indigo-50 dark:bg-indigo-950/40", block: "bg-indigo-200" },
  social: { text: "text-orange-700", soft: "bg-orange-50 dark:bg-orange-950/40", block: "bg-orange-200" },
  outdoors: { text: "text-teal-700", soft: "bg-teal-50 dark:bg-teal-950/40", block: "bg-teal-200" },
  culture: { text: "text-pink-700", soft: "bg-pink-50 dark:bg-pink-950/40", block: "bg-pink-200" },
  learn_make: { text: "text-sky-700", soft: "bg-sky-50 dark:bg-sky-950/40", block: "bg-sky-200" },
  business: { text: "text-slate-700", soft: "bg-slate-100 dark:bg-slate-800/60", block: "bg-slate-300" },
};
const NO_TONE = { text: "text-primary", soft: "bg-indigo-50 dark:bg-indigo-950/40", block: "bg-indigo-100" };

export function toneOf(item: { activity?: unknown; category?: unknown }) {
  const group = activityById(item.activity)?.group ?? currentCategory(item.category);
  return group ? GROUP_TONE[group] : NO_TONE;
}

export function coverOf(event: any): string | null {
  if (event?.coverImageUrl) return String(event.coverImageUrl);
  const gallery = Array.isArray(event?.gallery) ? event.gallery : [];
  const first = gallery.find((entry: any) => typeof entry === "string" ? entry : entry?.url);
  return first ? (typeof first === "string" ? first : first.url) : null;
}

/** "Sun 22 Nov", in the event's own city. Empty when there is no date. */
export function dayOf(event: any): string {
  const start = eventStartsAt(event);
  return start ? formatInZone(start, eventTimeZone(event), { weekday: true, year: false, time: false }) : "";
}

/** "09:30", or null when no start time was set. */
export function timeOf(event: any): string | null {
  const clock = parseClockTime(event?.startTime);
  return clock ? `${String(clock[0]).padStart(2, "0")}:${String(clock[1]).padStart(2, "0")}` : null;
}

/** The short place: the neighbourhood or venue, not the whole address. */
export function placeOf(event: any): string | null {
  const venue = typeof event?.venue === "string" ? event.venue : event?.venue?.name;
  if (venue) return String(venue);
  const first = String(event?.location || "").split(",").map((part) => part.trim()).filter(Boolean)[0];
  return first || event?.city || null;
}

/** The lowest ticket price, in euros. 0 is free. */
export function priceOf(event: any): number {
  const skus = Array.isArray(event?.ticketSkus) ? event.ticketSkus : [];
  const prices = skus.map((sku: any) => Number(sku?.pricePerPerson)).filter((value: number) => Number.isFinite(value) && value >= 0);
  if (prices.length) return Math.min(...prices);
  const legacy = Number(event?.pricePerPerson ?? event?.price ?? 0);
  return Number.isFinite(legacy) && legacy > 0 ? legacy : 0;
}

export function priceLabel(event: any): string {
  const price = priceOf(event);
  if (price <= 0) return "Free";
  const symbol = String(event?.currency || "EUR").toUpperCase() === "EUR" ? "€" : `${String(event?.currency).toUpperCase()} `;
  return `${symbol}${Number.isInteger(price) ? price : price.toFixed(2)}`;
}

/**
 * What a card says about the price (Tim, 11 Dec; boards SW1 and SW1b): the
 * ticket type only, never the amount. The amount is on the detail.
 */
export type TicketType = "free" | "paid" | "pwyw";

export const TICKET_TYPE_LABEL: Record<TicketType, string> = {
  free: "Free",
  paid: "Paid",
  pwyw: "Pay what you want",
};

/**
 * An event's ticket type, from its tickets' pricing (fixed, free_rsvp, pwyw,
 * combi). With more than one ticket the cheapest way in counts, as the list's
 * price does: a free ticket makes it Free, else a pay-what-you-want one.
 * Events from before ticket types read from their price.
 */
export function eventTicketType(event: any): TicketType {
  const skus = (Array.isArray(event?.ticketSkus) ? event.ticketSkus : []).filter(Boolean);
  if (skus.length) {
    const kinds = skus.map((sku: any): TicketType => {
      if (sku.pricingMode === "free_rsvp") return "free";
      if (sku.pricingMode === "pwyw") return "pwyw";
      const price = Number(sku.pricePerPerson);
      return sku.pricingMode !== "combi" && Number.isFinite(price) && price <= 0 ? "free" : "paid";
    });
    if (kinds.includes("free")) return "free";
    if (kinds.includes("pwyw")) return "pwyw";
    return "paid";
  }
  return priceOf(event) > 0 ? "paid" : "free";
}

/** "Free", "Paid" or "Pay what you want": what a card and a list row say instead of the amount. */
export function eventTicketLabel(event: any): string {
  return TICKET_TYPE_LABEL[eventTicketType(event)];
}

/**
 * What a price of 0 says where an amount is shown (the event page, its ticket
 * cards, the homepage card): "Free", or "Pay what you want" when the way in
 * is pay what you want with no minimum, as the Events list says. A free
 * ticket next to it still makes the event Free. Pass one ticket as
 * { ticketSkus: [ticket] }.
 */
export function zeroPriceLabel(event: any): string {
  return eventTicketType(event) === "pwyw" ? TICKET_TYPE_LABEL.pwyw : TICKET_TYPE_LABEL.free;
}

/** The same for a venue's open slot. */
export function slotTicketLabel(slot: Parameters<typeof slotTicketType>[0]): string {
  return TICKET_TYPE_LABEL[slotTicketType(slot)];
}

export function eventHref(event: any): string {
  return `/e/${event?.slug || event?.id}`;
}

/** Seats taken and the cap, when there is one. */
export function spotsLeft(event: any): number | null {
  const max = Number(event?.maxParticipants || 0);
  if (!max) return null;
  const taken = Number(event?.currentParticipants ?? event?.participantCount ?? 0);
  return Math.max(0, max - taken);
}

/**
 * One event as a row: picture, category, title, time and place; "Going" when
 * you booked it. With `ticket`, the ticket type the cards show (Free, Paid,
 * Pay what you want; Tim, 14 Dec), never the amount.
 */
export function EventRow({ event, action, sub, going = false, ticket = false }: { event: any; action?: React.ReactNode; sub?: string; going?: boolean; ticket?: boolean }) {
  const tone = toneOf(event);
  const cover = coverOf(event);
  const label = eventCategoryLabel(event);
  return (
    <li className="flex items-center gap-3 rounded-2xl border bg-white p-3 dark:bg-gray-900" data-testid={`event-row-${event.id}`}>
      <Link href={eventHref(event)} className="flex min-w-0 flex-1 items-center gap-3">
        <CoverImage
          src={cover}
          className="h-16 w-16 shrink-0 rounded-xl object-cover"
          loading="lazy"
          fallback={<span className={`h-16 w-16 shrink-0 rounded-xl ${tone.block}`} aria-hidden="true" />}
        />
        <span className="min-w-0">
          {(label || going || ticket) && (
            <span className="flex items-center gap-1.5">
              {label && <span className={`block truncate text-xs font-semibold ${tone.text}`}>{label}</span>}
              {ticket && (
                <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700 dark:bg-gray-800 dark:text-gray-300" data-testid={`event-ticket-type-${event.id}`}>
                  {eventTicketLabel(event)}
                </span>
              )}
              {going && <GoingBadge testId={`event-going-${event.id}`} />}
            </span>
          )}
          <span className="block truncate font-bold text-gray-950 dark:text-white">{event.title}</span>
          <span className="block truncate text-sm text-gray-500">
            {sub ?? [timeOf(event) ?? "Time to be set", placeOf(event)].filter(Boolean).join(" · ")}
          </span>
        </span>
      </Link>
      {action}
    </li>
  );
}

/** Where a slot's Book goes: its venue page, with the Book a spot sheet open on that day. */
export function slotHref(slot: ListedOpenSlot, day: string): string {
  return slot.venueSlug ? slotBookHref(slot.venueSlug, slot.id, day) : "/venues";
}

/** The slot's own photo, else its venue's (Tim, 10 Dec). */
export function slotCover(slot: ListedOpenSlot): string | null {
  return slot.photoUrl || slot.venueCover || null;
}

/**
 * The spots part of a slot's card on a day. A free slot holds spots, so it
 * says what is left ("3 left", "Full"); a slot cut into times says how many
 * times there are. A paid slot is still a request: the spots it opened.
 */
export function slotSpotsText(slot: ListedOpenSlot, day: string): string {
  return slotDaySummary(slot, day);
}

/**
 * A series whose first date is sold out while more dates come: the card and
 * the row say "Sold out on Wed 23 Dec · other dates open", not a plain Sold
 * out that reads as if the whole series were full. Null otherwise.
 */
export function slotSoldOutOnText(slot: ListedOpenSlot, day: string, days: string[] = [day]): string | null {
  const times = slotTimesWithSpots(slot, day, slot.booked || {});
  const soldOut = times.length > 0 && times.every((time) => time.full);
  return soldOut && days.length > 1 ? `${SLOT_SOLD_OUT} on ${formatSlotDay(day)} · other dates open` : null;
}

/** What Book does, in a line, when the venue wrote no line of its own. */
export function slotBookLine(slot: ListedOpenSlot): string {
  return slotBookingLine(slot, slot.venueName);
}

/**
 * A venue's open slot as a row among the events of its next day (Tim, 7 Dec):
 * the venue, the time, the spots it opened, and Book. One row per slot series
 * with its coming dates (point 121), and the great price with the walk-in
 * price crossed out (point 122; events keep Free, Paid or Pay what you want).
 */
export function SlotRow({ slot, day, days, times }: { slot: ListedOpenSlot & SlotExtras; day: string; days?: string[]; times?: string[] }) {
  const href = slotHref(slot, day);
  const cover = slotCover(slot);
  const dates = days && days.length > 1 ? days : null;
  const spots = slotSoldOutOnText(slot, day, days) ?? slotSpotsText(slot, day);
  return (
    <li className="flex items-center gap-3 rounded-2xl border bg-white p-3 dark:bg-gray-900" data-testid={`slot-row-${slot.id}-${day}`}>
      <Link href={href} className="flex min-w-0 flex-1 items-center gap-3">
        <CoverImage
          src={cover}
          className="h-16 w-16 shrink-0 rounded-xl object-cover"
          loading="lazy"
          fallback={<span className="h-16 w-16 shrink-0 rounded-xl bg-amber-100 dark:bg-amber-950/40" aria-hidden="true" />}
        />
        <span className="min-w-0">
          <span className="block truncate text-xs font-semibold text-amber-700 dark:text-amber-300">
            Open slot{slot.venueName ? ` · ${slot.venueName}` : ""}
          </span>
          <span className="block truncate font-bold text-gray-950 dark:text-white">{slot.title}</span>
          {slot.description && <span className="block truncate text-sm text-gray-700 dark:text-gray-300">{slot.description}</span>}
          {/* The venue is named on the first line already. The spots wrap
              instead of being cut off: they must stay readable on a phone. */}
          <span className="block text-sm text-gray-500">
            {formatSlotTime(slot)}
            {spots && <> · <span data-testid={`slot-row-spots-${slot.id}`}>{spots}</span></>}
          </span>
          {dates && (
            // Two lines on a phone: the dates must stay readable.
            <span className="line-clamp-2 text-sm text-gray-500" data-testid={`slot-row-dates-${slot.id}`}>
              {/* A date the venue moved says its own time (122.2). */}
              Next: {formatSeriesDays(dates, days && times && times.length === days.length ? times : null)}
            </span>
          )}
          <SlotPrice
            price={slotPriceView(slot)}
            className="text-sm font-bold text-gray-950 dark:text-white"
            testId={`slot-row-price-${slot.id}`}
          />
        </span>
      </Link>
      <Link
        href={href}
        className="shrink-0 rounded-xl bg-gray-950 px-3 py-2.5 text-sm font-bold text-white hover:bg-gray-800 dark:bg-white dark:text-gray-950"
        data-testid={`slot-book-${slot.id}-${day}`}
      >
        Book
      </Link>
    </li>
  );
}
