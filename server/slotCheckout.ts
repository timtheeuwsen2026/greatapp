import type { Express } from "express";
import { randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { experiences, venueOpenSlotDates, venueSlotBookings, venueSlotEvents, venues } from "@shared/schema";
import {
  applySlotDate,
  formatSlotDay,
  slotDateException,
  slotHoldLine,
  slotIsFree,
  slotMinimum,
  slotMinimumDeadline,
  slotMinScope,
  slotEventSlug,
  slotOpensLine,
  slotPaysOnline,
  slotTicketType,
  slotTimes,
  slotUnitPrice,
  type SlotAddon,
  type SlotTime,
} from "@shared/venueOpenSlots";
import {
  SLOT_DATE_CANCELLED_MESSAGE,
  slotBookingPolicy,
  slotCheckoutMetadata,
  slotCheckoutRefusal,
} from "@shared/slotRefundPolicy";
import { isAuthenticated } from "./supabaseAuth";
import { cityNow, liveSlot, slotAddonsFrom, slotDateCheck, slotTimesFor } from "./slotBookings";
import { groupEventIds, peopleInEvents, slotEventForExperience, type SlotOfEvent } from "./slotGroups";
import { processMVGSuccess } from "./mvg-scheduler";
import { slotDateExceptions } from "./slotDates";
import { refundIfDateCancelled } from "./slotDateCancellation";
import { reopenSlotEvent } from "./slotEventRetire";

/** The venue cancelled this date of the slot (122.4): it can't be booked. */
export class SlotDateCancelledError extends Error {
  constructor() {
    super(SLOT_DATE_CANCELLED_MESSAGE);
  }
}

/**
 * Paid open slots are real bookings (Tim, 11 Dec, point 3; Sultan's design).
 *
 * When the first person books a paid or pay what you want time, a hidden event
 * is made for that time: the venue is its host and linked venue, its one
 * ticket is the slot's price (fixed or pay what you want) with the slot's
 * add-ons, and its capacity is the time's spots. It is never listed
 * (hidden_from_public; venue_slot_events says which slot time it is). Then the
 * normal checkout runs, so add-ons, refunds, Plan, My bookings and payouts
 * work as for any event. Later bookings of the same time use the same event.
 *
 * How the venue is paid: as the linked venue of an event with a revenue share
 * of 100%. The payout run (24 hours after the time) takes Great's ticket fee,
 * pays the venue its own price for add-ons in full, and the rest of the ticket
 * money to the venue (buildDefaultRecipients; the organiser line is 0). A
 * venue without Stripe Connect is paid the same way events pay one today: its
 * share is held, it is asked to connect, and the hourly run pays the held
 * share once it has (payHeldRecipientShares).
 *
 * A minimum group (Tim, 11 Dec): the event has the slot's minimum, and the
 * deadline SLOT_MIN_DEADLINE_HOURS before the time (per day: before the day's
 * first time). Until the minimum is reached the card is only held
 * (capture_method manual); the event engine captures the holds when it is
 * reached and releases them when it is not (mvg-scheduler).
 */

/** The one ticket of a slot event. */
export const SLOT_TICKET_ID = "slot";

type VenueForEvent = {
  id: string;
  name: string;
  city?: string | null;
  location?: string | null;
  friendlyAddress?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
  coverImageUrl?: string | null;
  createdBy: string | null;
};

/** The name of a slot time's ticket: its time, "18:00 to 19:00". */
export function slotTicketName(time: SlotTime): string {
  return `${time.start} to ${time.end}`;
}

/** The ticket of a slot time: the slot's price, its add-ons at the venue's own price, the spots. */
export function slotTicket(slot: any, time: SlotTime) {
  const pwyw = slotTicketType(slot) === "pwyw";
  const price = slotUnitPrice(slot);
  const addons = (Array.isArray(slot.addons) ? slot.addons : []) as SlotAddon[];
  return {
    id: SLOT_TICKET_ID,
    ticketName: slotTicketName(time),
    pricingMode: pwyw ? ("pwyw" as const) : ("fixed" as const),
    pricePerPerson: pwyw ? 0 : price,
    ...(pwyw ? { minPrice: 0, suggestedPrice: price } : {}),
    depositPerPerson: 0,
    ticketCapacity: Math.max(1, Number(slot.spots) || 1),
    soldCount: 0,
    addonEnabled: addons.length > 0,
    // From the venue's own catalog: the venue is paid the whole price
    // (discount 0, no markup), and Great takes no fee on it.
    addons: addons.map((addon) => ({
      id: addon.id,
      addonName: addon.name,
      addonVenuePrice: Number(addon.price) || 0,
      addonChargeAmount: Number(addon.price) || 0,
      addonDiscountPct: 0,
      addonMarkup: 0,
    })),
  };
}

/**
 * The columns of the hidden event for one time of a slot. `requireMinimum` is
 * false when the slot has no minimum, or when its day group was already
 * reached: then the time is paid at once, like any event.
 */
export function slotEventValues(
  slot: any,
  venue: VenueForEvent,
  day: string,
  time: SlotTime,
  options: { requireMinimum: boolean; slug: string },
) {
  const minimum = slotMinimum(slot);
  const requireMinimum = !!minimum && options.requireMinimum;
  const deadline = requireMinimum ? slotMinimumDeadline(slot, day, time.start) : null;
  const ticket = slotTicket(slot, time);
  const price = ticket.pricingMode === "pwyw" ? 0 : ticket.pricePerPerson;
  const anchored = new Date(`${day}T12:00:00Z`);
  const latitude = Number(venue.latitude);
  const longitude = Number(venue.longitude);
  return {
    slug: options.slug,
    title: String(slot.title || "Open slot").slice(0, 255),
    description: slot.description || `${slot.title} at ${venue.name}.`,
    shortDescription: slot.description ? String(slot.description).slice(0, 500) : null,
    category: "other" as const,
    experienceType: "one-day" as const,
    coverImageUrl: slot.photoUrl || venue.coverImageUrl || null,
    location: venue.location || venue.friendlyAddress || venue.city || venue.name,
    city: venue.city || null,
    venue: venue.name,
    latitude: Number.isFinite(latitude) && venue.latitude != null ? latitude : null,
    longitude: Number.isFinite(longitude) && venue.longitude != null ? longitude : null,
    startDate: anchored,
    endDate: anchored,
    startTime: time.start,
    endTime: time.end,
    price: price.toFixed(2),
    pricePerPerson: price.toFixed(2),
    currency: String(slot.currency || "EUR").toLowerCase(),
    ticketSkus: [ticket] as any,
    maxParticipants: ticket.ticketCapacity,
    status: "approved" as const,
    hiddenFromPublic: true,
    creatorId: venue.createdBy!,
    linkedVenueId: venue.id,
    depositEnabled: false,
    escrowEnabled: false,
    // The venue is paid all of the ticket money after Great's fee.
    venueCompensationModel: "revenue_share",
    venueRevenueSharePct: "100.00",
    requireMinimumParticipants: requireMinimum,
    mvgEnabled: requireMinimum,
    minimumParticipants: requireMinimum ? minimum! : 0,
    mvgMin: requireMinimum ? minimum! : 0,
    mvgDeadline: deadline,
    mvgStatus: "pending" as const,
  };
}

/**
 * The bookable time of a slot that starts at `start`, or null. With a day, as
 * the time is on that date: a changed date has its own (point 122.2).
 */
async function timeOf(slot: any, start: string, day?: string): Promise<SlotTime | null> {
  let date = slot;
  if (day) {
    const exceptions = (await slotDateExceptions([slot.id], day, day)).get(slot.id) ?? [];
    date = applySlotDate(slot, slotDateException({}, day, exceptions));
  }
  return slotTimes(date).find((time) => time.start === start) ?? null;
}

type Executor = Pick<typeof db, "select" | "update">;

/**
 * Keeps a slot time's hidden event in step with its date (point 122.2): the
 * time, the price and the spots future buyers see, and the title, line and
 * photo. Bookings already made keep what they paid (their own rows). With a
 * minimum not reached yet, the deadline moves with the time. `slot` is the
 * slot as it is on that date (slotOnDate).
 */
export async function syncSlotEvent(
  executor: Executor,
  experienceId: string,
  slot: any,
  venue: Pick<VenueForEvent, "name" | "coverImageUrl"> & Partial<VenueForEvent>,
  day: string,
  time: SlotTime,
): Promise<void> {
  const [event] = await executor
    .select({
      ticketSkus: experiences.ticketSkus,
      requireMinimumParticipants: experiences.requireMinimumParticipants,
      mvgStatus: experiences.mvgStatus,
    })
    .from(experiences)
    .where(eq(experiences.id, experienceId))
    .limit(1);
  if (!event) return;
  const values = slotEventValues(slot, { id: "", createdBy: null, ...venue } as VenueForEvent, day, time, { requireMinimum: false, slug: "" });
  const [ticket] = values.ticketSkus as any[];
  const skus = Array.isArray(event.ticketSkus) && event.ticketSkus.length ? (event.ticketSkus as any[]) : [ticket];
  const ticketSkus = skus.map((sku: any) => (sku?.id === SLOT_TICKET_ID || skus.length === 1
    ? { ...sku, ...ticket, soldCount: sku?.soldCount ?? 0 }
    : sku));
  const deadline = event.requireMinimumParticipants && event.mvgStatus === "pending" ? slotMinimumDeadline(slot, day, time.start) : undefined;
  await executor
    .update(experiences)
    .set({
      title: values.title,
      description: values.description,
      shortDescription: values.shortDescription,
      coverImageUrl: values.coverImageUrl,
      startTime: values.startTime,
      endTime: values.endTime,
      price: values.price,
      pricePerPerson: values.pricePerPerson,
      maxParticipants: values.maxParticipants,
      ticketSkus: ticketSkus as any,
      ...(deadline ? { mvgDeadline: deadline } : {}),
      updatedAt: new Date(),
    })
    .where(eq(experiences.id, experienceId));
}

/**
 * The hidden event of a slot time: the one made by an earlier booking, else a
 * new one. Made under a lock on the slot, so two first bookings at once make
 * one event. `slot` is the slot as it is on that date: an event made before
 * the date or the series changed is brought in step first.
 */
export async function ensureSlotEvent(slot: any, venue: VenueForEvent, day: string, time: SlotTime): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM venue_open_slots WHERE id = ${slot.id} FOR UPDATE`);
    // A date the venue cancelled takes no bookings; checked under the same
    // lock the cancellation takes, so the two can't cross (122.4).
    const [dateRow] = await tx
      .select({ status: venueOpenSlotDates.status })
      .from(venueOpenSlotDates)
      .where(and(eq(venueOpenSlotDates.slotId, slot.id), eq(venueOpenSlotDates.day, day)))
      .limit(1);
    if (dateRow?.status === "cancelled") throw new SlotDateCancelledError();
    const [existing] = await tx
      .select({ experienceId: venueSlotEvents.experienceId })
      .from(venueSlotEvents)
      .where(and(eq(venueSlotEvents.slotId, slot.id), eq(venueSlotEvents.day, day), eq(venueSlotEvents.startTime, time.start)))
      .limit(1);
    if (existing) {
      // Cancelled while the slot was down or the day closed: it is bookable again.
      await reopenSlotEvent(tx, existing.experienceId);
      await syncSlotEvent(tx, existing.experienceId, slot, venue, day, time);
      return existing.experienceId;
    }

    // Per day: a time whose day already went ahead is paid at once.
    let requireMinimum = !!slotMinimum(slot);
    if (requireMinimum && slotMinScope(slot) === "day") {
      const siblings = await tx
        .select({ mvgStatus: experiences.mvgStatus, require: experiences.requireMinimumParticipants })
        .from(venueSlotEvents)
        .innerJoin(experiences, eq(experiences.id, venueSlotEvents.experienceId))
        .where(and(eq(venueSlotEvents.slotId, slot.id), eq(venueSlotEvents.day, day)));
      if (siblings.some((row) => row.mvgStatus === "met" || row.require === false)) requireMinimum = false;
    }
    const slug = slotEventSlug(day, time.start, randomBytes(4).toString("hex"));
    const [event] = await tx
      .insert(experiences)
      .values(slotEventValues(slot, venue, day, time, { requireMinimum, slug }) as any)
      .returning({ id: experiences.id });
    await tx.insert(venueSlotEvents).values({ slotId: slot.id, day, startTime: time.start, experienceId: event.id });
    return event.id;
  });
}

/** The checkout of a slot event: the normal event checkout with this ticket, the people and the add-ons. */
export function slotCheckoutHref(experienceId: string, people: number, addonIds: string[]): string {
  const params = new URLSearchParams({ ticketSkuId: SLOT_TICKET_ID, quantity: String(people), paymentMode: "full" });
  if (addonIds.length) params.set("addons", JSON.stringify(addonIds.map((id) => ({ id, quantity: 1 }))));
  return `/checkout/${experienceId}?${params.toString()}`;
}

// ── Hooks for the event checkout (server/routes.ts) ─────────────────────────

/**
 * True when a booking of this event only holds the card: a paid slot time
 * with a minimum that is not reached yet. The checkout then makes the payment
 * with capture_method manual, and the booking stays pending (held) until the
 * minimum-group engine captures it.
 */
function holdsCard(found: SlotOfEvent | null, experience: any): boolean {
  if (!found || slotIsFree(found.slot) || !slotMinimum(found.slot)) return false;
  return !!experience?.requireMinimumParticipants && experience?.mvgStatus !== "met";
}

export type SlotBookingOutcome = {
  groupMet: boolean;
  justMet: boolean;
  count: number;
  minimum: number | null;
  deadline: string | null;
  /** The venue cancelled the date while this person was paying: refunded at once. */
  dateCancelled?: boolean;
};

/**
 * After an event booking of a slot time: the spot is written to
 * venue_slot_bookings (so spots left and `booked` count it), and with a
 * minimum the group is counted. The booking that reaches the minimum confirms
 * every event of the group at once: the engine captures the held cards,
 * schedules the payout and tells everyone (processMVGSuccess).
 */
async function afterBooking(found: SlotOfEvent, booking: any, experience: any): Promise<SlotBookingOutcome> {
  const { slot, link } = found;
  // Paid after the venue cancelled this date (the checkout was open while it
  // did): refunded at once, like everyone else's on the date (122.4).
  if (await refundIfDateCancelled(link.experienceId)) {
    return { groupMet: false, justMet: false, count: 0, minimum: null, deadline: null, dateCancelled: true };
  }
  const time = await timeOf(slot, link.startTime, String(link.day).slice(0, 10));
  const held = ["pending", "deposit_authorized"].includes(String(booking.status));
  await db
    .insert(venueSlotBookings)
    .values({
      slotId: slot.id,
      venueId: slot.venueId,
      userId: booking.userId,
      day: link.day,
      startTime: link.startTime,
      endTime: time?.end ?? slot.endTime,
      people: Math.max(1, Number(booking.ticketQuantity) || 1),
      status: held ? "held" : "confirmed",
      addons: (Array.isArray(booking.addonItems) ? booking.addonItems : []).map((item: any) => ({
        id: String(item.id), name: String(item.name), price: Number(item.unitPrice) || 0, currency: slot.currency || "EUR",
      })),
      bookingId: booking.id,
      experienceId: link.experienceId,
    })
    .onConflictDoNothing();

  const minimum = slotMinimum(slot);
  const deadline = experience?.mvgDeadline ? new Date(experience.mvgDeadline).toISOString() : null;
  if (!minimum) return { groupMet: true, justMet: false, count: 0, minimum: null, deadline: null };
  const eventIds = await groupEventIds(found);
  const count = await peopleInEvents(eventIds);
  if (count < minimum) return { groupMet: false, justMet: false, count, minimum, deadline };

  const pending = await db
    .select({ id: experiences.id })
    .from(experiences)
    .where(and(
      inArray(experiences.id, eventIds),
      eq(experiences.requireMinimumParticipants, true),
      eq(experiences.mvgStatus, "pending"),
    ));
  for (const event of pending) {
    try {
      await processMVGSuccess(event.id);
    } catch (error: any) {
      // The deadline run tries again: the event stays pending.
      console.error(`[Slot minimum] Could not confirm ${event.id}:`, error?.message || error);
    }
  }
  await db
    .update(venueSlotBookings)
    .set({ status: "confirmed", updatedAt: new Date() })
    .where(and(inArray(venueSlotBookings.experienceId, eventIds), eq(venueSlotBookings.status, "held")));
  return { groupMet: true, justMet: pending.length > 0, count, minimum, deadline };
}

/** What the person who just booked is told. */
function bookingMessage(found: SlotOfEvent, outcome: SlotBookingOutcome | null, heldForGroup: boolean): string | null {
  if (outcome?.dateCancelled) {
    return "The venue cancelled this date while you were paying, so your booking is cancelled and refunded in full.";
  }
  if (!outcome?.minimum) return null;
  const when = `${formatSlotDay(found.link.day)}, ${found.link.startTime}`;
  if (outcome.justMet) return `It's on: ${outcome.minimum} people are in for ${when}. Your payment is confirmed.`;
  if (outcome.groupMet) return `Booked for ${when}. It goes ahead.`;
  return `Reserved for ${when}. ${outcome.count} of ${outcome.minimum} people are in. ${heldForGroup ? slotHoldLine(outcome.minimum, outcome.deadline) : ""}`.trim();
}

/**
 * Why a slot time's event can't be paid for now, or null (points 122.2,
 * 122.3): the slot was taken down, its date was cancelled or changed so the
 * time is gone, or bookings closed (the cut-off). Asked before any money
 * moves (create-payment-intent); null for any other event.
 */
async function closedMessage(found: SlotOfEvent | null): Promise<string | null> {
  if (!found) return null;
  const row = await liveSlot(found.slot.id);
  if (!row) return "This slot is no longer open";
  const { refusal } = await slotDateCheck(row.slot, String(found.link.day).slice(0, 10), found.link.startTime);
  return refusal;
}

/** The slot side of the event checkout, used by server/routes.ts. */
export const slotEvents = {
  forExperience: slotEventForExperience,
  holdsCard,
  afterBooking,
  bookingMessage,
  closedMessage,
  // The refund policy and house rules, accepted with the tick box (122.4):
  // asked before a payment is set up, stamped on the PaymentIntent, copied
  // onto the booking (@shared/slotRefundPolicy).
  checkoutRefusal: slotCheckoutRefusal,
  checkoutMetadata: slotCheckoutMetadata,
  bookingPolicy: slotBookingPolicy,
};

// ── Book a paid time ────────────────────────────────────────────────────────

const checkoutInputSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day"),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time"),
  people: z.coerce.number().int().min(1, "At least 1 person").max(50).optional().default(1),
  addonIds: z.array(z.string().min(1).max(100)).max(20).optional().default([]),
});

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

export function registerSlotCheckoutRoutes(app: Express) {
  /**
   * Book a paid or pay what you want time: checks the time can be booked,
   * makes (or finds) its hidden event and answers with the checkout to open.
   * Nothing is charged here; the checkout takes the payment or holds the card.
   */
  app.post("/api/venue-open-slots/:id/checkout", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Log in to book" });
      const parsed = checkoutInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check your booking" });
      const input = parsed.data;
      const row = await liveSlot(req.params.id);
      if (!row) return res.status(404).json({ message: "This slot is no longer open" });
      if (row.venueOwner === userId) return res.status(400).json({ message: "This is your own slot" });
      if (slotIsFree(row.slot)) return res.status(409).json({ message: "This slot is free. Book the time directly." });
      if (!slotPaysOnline(row.slot)) {
        return res.status(409).json({ message: "The venue agrees the price for this slot in a chat. Send a request instead." });
      }
      const now = cityNow();
      // A cancelled date, a time past the booking cut-off (points 122.2, 122.3).
      const check = await slotDateCheck(row.slot, input.day, input.startTime, now);
      if (check.refusal || !check.date) return res.status(409).json({ message: check.refusal || "That time can't be booked. Pick another one." });
      const available = await slotTimesFor(row.slot, input.day, 1, now);
      const time = available.find((entry) => entry.day === input.day)?.times.find((entry) => entry.start === input.startTime);
      if (!time) return res.status(409).json({ message: "That time can't be booked. Pick another one." });
      if (time.closed) {
        return res.status(409).json({ message: "Too few people booked this time by the deadline, so it is off. Pick another time." });
      }
      if (time.opensAt) return res.status(409).json({ message: `${slotOpensLine(time.opensAt)}.` });
      if (time.left <= 0) return res.status(409).json({ message: "This time is sold out. Pick another one." });
      if (input.people > time.left) {
        return res.status(409).json({ message: `Only ${time.left} ${time.left === 1 ? "spot" : "spots"} left at this time` });
      }
      const [venue] = await db
        .select({
          id: venues.id,
          name: venues.name,
          city: venues.city,
          location: venues.location,
          friendlyAddress: venues.friendlyAddress,
          latitude: venues.latitude,
          longitude: venues.longitude,
          coverImageUrl: venues.coverImageUrl,
          createdBy: venues.createdBy,
        })
        .from(venues)
        .where(eq(venues.id, row.slot.venueId))
        .limit(1);
      if (!venue?.createdBy) return res.status(404).json({ message: "This slot is no longer open" });
      const known = new Set(((row.slot.addons ?? []) as SlotAddon[]).map((addon) => addon.id));
      const addonIds = slotAddonsFrom(input.addonIds.filter((id) => known.has(id)), [], (row.slot.addons ?? []) as SlotAddon[])
        .map((addon) => addon.id);
      // The slot as it is on that date: a changed date's own price, spots and time.
      let experienceId: string;
      try {
        experienceId = await ensureSlotEvent(check.date, venue, input.day, { start: time.start, end: time.end });
      } catch (error) {
        if (error instanceof SlotDateCancelledError) return res.status(409).json({ message: error.message });
        throw error;
      }
      res.json({
        experienceId,
        ticketSkuId: SLOT_TICKET_ID,
        quantity: input.people,
        addonIds,
        checkoutUrl: slotCheckoutHref(experienceId, input.people, addonIds),
      });
    } catch (error) {
      console.error("Error starting a slot checkout:", error);
      res.status(500).json({ message: "Could not start the booking" });
    }
  });
}

