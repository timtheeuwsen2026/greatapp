import { describe, expect, it, vi } from "vitest";
import { bookingClosedMessage } from "@shared/eventLifecycle";
import { countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise } from "@shared/groupCount";
import * as choices from "@shared/addonChoices";
import { getTicketAddon } from "@shared/ticketAddons";
import { eventFeeRates, feeSnapshotFromMetadata } from "@shared/platformFees";
import { sumBookingTicketQuantity } from "@shared/ticketDeduction";
import { depositAfterDiscount } from "@shared/discountLinks";
import { isMvgDeadlineDue } from "../mvgDeadlineRules";
import { slotMinimum } from "@shared/venueOpenSlots";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import {
  SLOT_DATE_CANCELLED_MESSAGE,
  SLOT_TIME_GONE_MESSAGE,
  slotBookingPolicy,
  slotCheckoutMetadata,
  slotCheckoutRefusal,
} from "@shared/slotRefundPolicy";
import { isSlotEventSlug, slotTimeFullMessage } from "@shared/venueOpenSlots";

/**
 * Paid open slot times are real bookings (Tim, 11 Dec): a hidden event per
 * time, the normal checkout, and with a minimum group the card is only held
 * until the minimum is reached. Drives the real create-payment-intent, the
 * real booking code and the real deadline run with Stripe and the database
 * replaced.
 */

vi.mock("../db", () => ({ db: {} }));
vi.mock("../supabaseAuth", () => ({ isAuthenticated: () => undefined }));
vi.mock("../slotBookings", () => ({ cityNow: () => ({}), liveSlot: async () => null, slotAddonsFrom: () => [], slotTimesFor: async () => [] }));
vi.mock("../slotGroups", () => ({ groupEventIds: async () => [], peopleInEvents: async () => 0, slotEventForExperience: async () => null }));
vi.mock("../mvg-scheduler", () => ({ processMVGSuccess: async () => {} }));
vi.mock("../slotDateCancellation", () => ({ refundIfDateCancelled: async () => false }));

const { slotEventValues, slotTicket, slotCheckoutHref, SLOT_TICKET_ID } = await import("../slotCheckout");
const slotFeeSettings = await import("../slotFeeSettings");
const { DEFAULT_SLOT_FEE_SETTINGS } = await import("@shared/slotFees");
// Great's fee on slots (122.1) with the starting bands, instead of the database.
const slotFeeDeps = {
  slotBookingFee: (venueId: string, price: number, spots: number) =>
    slotFeeSettings.slotBookingFee(venueId, price, spots, async () => DEFAULT_SLOT_FEE_SETTINGS),
  slotFeeForBooking: (input: any) => slotFeeSettings.slotFeeForBooking(input, async () => DEFAULT_SLOT_FEE_SETTINGS),
  slotFeeMetadata: slotFeeSettings.slotFeeMetadata,
};

const SLOT = {
  id: "slot-1", venueId: "huella", title: "Open gym", description: "Train with others", photoUrl: null,
  startTime: "10:00", endTime: "17:00", slotMinutes: 60, spots: 10, pricePerPerson: "10", priceUnit: "hour",
  currency: "EUR", ticketType: "paid", minPeople: 4, minScope: "time",
  addons: [{ id: "coffee", name: "Coffee", price: 3 }],
};
const VENUE = { id: "huella", name: "La Huella", city: "Barcelona", location: "Gran Via 1", latitude: "41.38", longitude: "2.17", coverImageUrl: "/c.jpg", createdBy: "rosa" };

describe("the hidden event of a slot time", () => {
  it("is never listed, has the venue as host and linked venue, and the time's spots", () => {
    const values = slotEventValues(SLOT, VENUE, "2026-12-14", { start: "13:00", end: "14:00" }, { requireMinimum: true, slug: "slot-x" });
    expect(values).toMatchObject({
      hiddenFromPublic: true, status: "approved", creatorId: "rosa", linkedVenueId: "huella",
      startTime: "13:00", endTime: "14:00", maxParticipants: 10, city: "Barcelona", currency: "eur",
      // The venue gets all the ticket money after Great's fee.
      venueCompensationModel: "revenue_share", venueRevenueSharePct: "100.00",
      requireMinimumParticipants: true, minimumParticipants: 4, mvgMin: 4, mvgStatus: "pending",
    });
    // Three hours before 13:00 Barcelona time (UTC+1 in December).
    expect(values.mvgDeadline?.toISOString()).toBe("2026-12-14T09:00:00.000Z");
    expect(values.price).toBe("10.00");
  });

  it("is paid at once when there is no minimum, or its day already went ahead", () => {
    const none = slotEventValues({ ...SLOT, minPeople: null }, VENUE, "2026-12-14", { start: "13:00", end: "14:00" }, { requireMinimum: true, slug: "a" });
    expect(none).toMatchObject({ requireMinimumParticipants: false, mvgDeadline: null, minimumParticipants: 0 });
    const reached = slotEventValues(SLOT, VENUE, "2026-12-14", { start: "13:00", end: "14:00" }, { requireMinimum: false, slug: "b" });
    expect(reached.requireMinimumParticipants).toBe(false);
  });

  it("sells one ticket at the slot's price, with the venue's add-ons at the venue's own price", () => {
    const ticket = slotTicket(SLOT, { start: "13:00", end: "14:00" });
    expect(ticket).toMatchObject({ id: SLOT_TICKET_ID, ticketName: "13:00 to 14:00", pricingMode: "fixed", pricePerPerson: 10, ticketCapacity: 10 });
    const [addon] = choices.getTicketAddons(ticket as any);
    // Venue-priced with no markup: the venue keeps the whole €3 and no fee is taken from it.
    expect(addon).toMatchObject({ id: "coffee", name: "Coffee", unitPrice: 3, venueAmount: 3, venuePriced: true });
    const [line] = choices.quoteAddonChoices(ticket as any, [{ id: "coffee", quantity: 1 }], 1);
    expect(choices.venuePricedAddonCents([line])).toEqual({ gross: 300, venue: 300, markup: 0 });
  });

  it("sells pay what you want with the venue's amount as the suggestion", () => {
    const ticket = slotTicket({ ...SLOT, ticketType: "pwyw", priceUnit: "person", pricePerPerson: "8" }, { start: "13:00", end: "14:00" });
    expect(ticket).toMatchObject({ pricingMode: "pwyw", pricePerPerson: 0, minPrice: 0, suggestedPrice: 8 });
  });

  it("opens the normal checkout with the ticket, the people and one of each add-on", () => {
    const href = slotCheckoutHref("exp-1", 2, ["coffee"]);
    const url = new URL(href, "https://x.test");
    expect(url.pathname).toBe("/checkout/exp-1");
    expect(url.searchParams.get("ticketSkuId")).toBe("slot");
    expect(url.searchParams.get("quantity")).toBe("2");
    expect(choices.parseAddonSelections(url.searchParams.get("addons"))).toEqual([{ id: "coffee", quantity: 1 }]);
  });
});

// ── The checkout, with a slot time ──────────────────────────────────────────

const TICKET = { id: "slot", ticketName: "13:00 to 14:00", pricingMode: "fixed", pricePerPerson: 10, depositPerPerson: 0, ticketCapacity: 10 };
const found = { link: { slotId: "slot-1", day: "2026-12-14", startTime: "13:00", experienceId: "exp-1" }, slot: SLOT };

function slotEventsFor(hold: boolean, outcome: any = { groupMet: false, justMet: false, count: 1, minimum: 4, deadline: null }, closed: string | null = null) {
  return {
    forExperience: vi.fn(async () => found),
    holdsCard: vi.fn(() => hold),
    afterBooking: vi.fn(async () => outcome),
    bookingMessage: vi.fn(() => "Reserved for Mon 14 Dec, 13:00. 1 of 4 people are in."),
    closedMessage: vi.fn(async () => closed),
    // The real refund-policy hooks (122.4).
    checkoutRefusal: slotCheckoutRefusal,
    checkoutMetadata: slotCheckoutMetadata,
    bookingPolicy: slotBookingPolicy,
  };
}

function experience(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-1", currency: "eur", ticketPlatformFeePct: "15", addonPlatformFeePct: "0", ticketSkus: [TICKET],
    requireMinimumParticipants: true, mvgStatus: "pending", mvgMin: 4, minimumParticipants: 4, ...overrides,
  };
}

function intentRoute(event: any, slotEvents: any, available = 10) {
  const create = vi.fn(async (_data: any) => ({ id: "pi_1", client_secret: "pi_1_secret" }));
  const route = routeFunction("/api/create-payment-intent", {
    slotEvents, ...slotFeeDeps, bookingClosedMessage, getOrCreateStripeCustomer: vi.fn(async () => "cus_buyer"),
    isSlotEventSlug, slotTimeFullMessage, SLOT_TIME_GONE_MESSAGE, SLOT_DATE_CANCELLED_MESSAGE,
    ...choices, getTicketAddon, eventFeeRates, depositAfterDiscount,
    stripe: { paymentIntents: { create } },
    storage: { getExperience: async () => event, getAcceptedVenueContractForExperience: async () => null },
    parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    hasExperiencePassed: () => false, getAvailableTicketQuantity: async () => available,
    getSoldAddonQuantity: async () => 0, resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }),
    getDepositSchedule: () => ({ available: false }), getStripeMinimumChargeMinorUnits: () => 50,
  }, "post");
  return { route, create };
}

describe("create-payment-intent for a slot time", () => {
  it("only holds the card while the minimum is not reached", async () => {
    const { route, create } = intentRoute(experience(), slotEventsFor(true));
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 2, acceptSlotPolicy: true } }, response);
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({ cardHold: true, fullPrice: 20 });
    expect(create.mock.calls[0][0]).toMatchObject({ amount: 2000, capture_method: "manual" });
  });

  it("charges at once when there is no minimum to wait for", async () => {
    const { route, create } = intentRoute(experience({ requireMinimumParticipants: false }), slotEventsFor(false));
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, acceptSlotPolicy: true } }, response);
    expect(response.body.cardHold).toBe(false);
    expect(create.mock.calls[0][0].capture_method).toBeUndefined();
  });

  it("says a full time is sold out, as the slot screens do, not that 0 tickets remain", async () => {
    const { route, create } = intentRoute(experience({ requireMinimumParticipants: false }), slotEventsFor(false), 0);
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, acceptSlotPolicy: true } }, response);
    expect(response.statusCode).toBe(409);
    expect(response.body.message).toBe("This time is sold out. Pick another one.");
    expect(create).not.toHaveBeenCalled();

    const two = intentRoute(experience({ requireMinimumParticipants: false }), slotEventsFor(false), 1);
    const short = routeResponse();
    await two.route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 2, acceptSlotPolicy: true } }, short);
    expect(short.body.message).toBe("Only 1 spot left at this time");
  });

  // Points 122.2 and 122.3: a cancelled date or a time past the booking
  // cut-off is refused before any money moves.
  it("takes no payment once the time is closed", async () => {
    const closed = "Bookings close 2 hours before the start. Pick another time.";
    const slotEvents = slotEventsFor(false, undefined, closed);
    const { route, create } = intentRoute(experience({ requireMinimumParticipants: false }), slotEvents);
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1 } }, response);
    expect(response.statusCode).toBe(409);
    expect(response.body.message).toBe(closed);
    expect(slotEvents.closedMessage).toHaveBeenCalledWith(found);
    expect(create).not.toHaveBeenCalled();
  });
});

function bookingFunction(event: any, slotEvents: any, intentStatus = "requires_capture", cancelEventAndRefund = vi.fn(async () => ({ ok: true, refunded: 1, freeCancelled: 0, failed: [] }))) {
  const createBooking = vi.fn(async (data: any) => ({ id: "booking-1", userId: "buyer", ...data }));
  const intent = {
    id: "pi_1", status: intentStatus, amount: 1000, currency: "eur",
    metadata: { experienceId: "exp-1", userId: "buyer", ticketSkuId: "slot", ticketQuantity: "1", unitPrice: "10", ticketPlatformFeePct: "15", addonPlatformFeePct: "0" },
  };
  const stripe = {
    paymentIntents: {
      create: vi.fn(),
      retrieve: vi.fn(async () => intent),
      capture: vi.fn(async () => ({ ...intent, status: "succeeded" })),
    },
  };
  const completeMVGSuccess = vi.fn(async () => {});
  const remindPayoutAccountSetup = vi.fn(async () => 0);
  const storage = {
    getBookingByPaymentIntent: async () => null, getExperience: async () => event,
    getUser: async () => null, createBooking, getBookingsByExperience: async () => [{ status: "pending", ticketQuantity: 4 }],
    createExperienceMessage: async () => {}, getExperiencePartner: async () => null,
    getPromoterExperienceByShareToken: async () => null, getEventPartnerTracking: async () => null,
  };
  const finalize = routeFunction("createBookingForUser", {
    slotEvents, ...slotFeeDeps, bookingClosedMessage, countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise,
    remindPayoutAccountSetup, completeMVGSuccess,
    ...choices, eventFeeRates, feeSnapshotFromMetadata, depositAfterDiscount, storage, stripe,
    ensureBookingAccount: async (id: string) => id, parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    getAvailableTicketQuantity: async () => 10, getSoldAddonQuantity: async () => 0,
    resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }), getDepositSchedule: () => ({ available: false }),
    randomBytes: () => ({ toString: () => "qr-token" }), sumBookingTicketQuantity,
    sendBookingNotificationsAfterPayment: vi.fn(async () => {}), hasExperiencePassed: () => false,
    broadcastMVGUpdate: () => {}, recordAttendanceUnlocks: async () => {},
    isSlotEventSlug, SLOT_TIME_GONE_MESSAGE, SLOT_DATE_CANCELLED_MESSAGE, cancelEventAndRefund,
  });
  return { finalize, createBooking, stripe, completeMVGSuccess, cancelEventAndRefund, remindPayoutAccountSetup };
}

const PAID = { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, paymentType: "full", amount: 10, stripePaymentIntentId: "pi_1" };

describe("a booking of a slot time", () => {
  it("keeps the card held and the booking pending while the minimum is not reached", async () => {
    const slotEvents = slotEventsFor(true);
    const { finalize, createBooking, stripe, completeMVGSuccess } = bookingFunction(experience(), slotEvents);
    const result = await finalize("buyer", PAID);

    expect(result.status).toBe(200);
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ status: "pending", stripePaymentIntentId: "pi_1" }), expect.anything());
    // The slot counts its own group (per time or per day), not the event engine's single-event check.
    expect(completeMVGSuccess).not.toHaveBeenCalled();
    expect(slotEvents.afterBooking).toHaveBeenCalledWith(found, expect.objectContaining({ id: "booking-1" }), expect.anything());
    expect(slotEvents.bookingMessage).toHaveBeenCalledWith(found, expect.anything(), true);
    expect(result.body.message).toMatch(/1 of 4/);
  });

  it("is charged at once when the group already went ahead", async () => {
    const slotEvents = slotEventsFor(false, { groupMet: true, justMet: false, count: 5, minimum: 4, deadline: null });
    const { finalize, createBooking, stripe } = bookingFunction(experience({ mvgStatus: "met" }), slotEvents);
    await finalize("buyer", PAID);
    expect(stripe.paymentIntents.capture).toHaveBeenCalledWith("pi_1");
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ status: "fully_paid" }), expect.anything());
  });

  it("says the group is complete when this booking reached the minimum", async () => {
    const slotEvents = slotEventsFor(true, { groupMet: true, justMet: true, count: 4, minimum: 4, deadline: null });
    const { finalize } = bookingFunction(experience(), slotEvents);
    const result = await finalize("buyer", PAID);
    expect(result.body.mvgResult).toMatchObject({ action: "mvg_confirmed", currentBookings: 4, mvgMin: 4 });
  });
});

// ── A time that closed while the checkout was open (122.2, 122.3, 122.4) ──

describe("a slot time that closed or was let go while someone was paying", () => {
  const unlinked = () => ({ ...slotEventsFor(false), forExperience: vi.fn(async () => null) });

  it("sets up no payment for a time the venue let go", async () => {
    const { route, create } = intentRoute(experience({ slug: "slot-2026-12-14-1300-abcd", requireMinimumParticipants: false }), unlinked());
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, acceptSlotPolicy: true } }, response);
    expect(response.statusCode).toBe(409);
    expect(response.body.message).toBe("The venue no longer offers this time. Pick another one.");
    expect(create).not.toHaveBeenCalled();
  });

  it("makes no booking without a payment once the time is closed (a day closed, the slot taken down, the cut-off)", async () => {
    // Pay what you want at €0, or a booking sent straight to /api/bookings.
    const closed = "The venue is closed on Mon 14 Dec. Pick another date.";
    const slotEvents = slotEventsFor(false, undefined, closed);
    const { finalize, createBooking } = bookingFunction(experience({ slug: "slot-2026-12-14-1300-abcd", requireMinimumParticipants: false }), slotEvents);
    const result = await finalize("buyer", { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, paymentType: "full", amount: 0, acceptSlotPolicy: true });
    expect(result).toMatchObject({ status: 409, body: { message: closed } });
    expect(slotEvents.closedMessage).toHaveBeenCalledWith(found);
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("makes no booking without a payment on a date the venue cancelled", async () => {
    const { finalize, createBooking } = bookingFunction(experience({ slug: "slot-2026-12-14-1300-abcd", status: "cancelled" }), slotEventsFor(false));
    const result = await finalize("buyer", { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, paymentType: "full", amount: 0, acceptSlotPolicy: true });
    expect(result).toMatchObject({ status: 409, body: { message: SLOT_DATE_CANCELLED_MESSAGE } });
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("refunds at once a payment that finished on a time the venue let go", async () => {
    const event = experience({ slug: "slot-2026-12-14-1300-abcd", status: "cancelled", requireMinimumParticipants: false, cancellationReason: "The venue took this slot down" });
    const { finalize, createBooking, cancelEventAndRefund, remindPayoutAccountSetup } = bookingFunction(event, unlinked(), "succeeded");
    const result = await finalize("buyer", PAID);
    // The money is in, so the booking is made, then refunded with its event.
    expect(createBooking).toHaveBeenCalled();
    expect(cancelEventAndRefund).toHaveBeenCalledWith("exp-1", "The venue took this slot down");
    expect(result.body.message).toBe("The venue no longer offers this time. Your booking is cancelled and refunded in full.");
    // Nobody is asked to set up payouts for money that went straight back.
    expect(remindPayoutAccountSetup).not.toHaveBeenCalled();
  });

  it("leaves an ordinary event's booking alone", async () => {
    const { finalize, cancelEventAndRefund } = bookingFunction(experience({ slug: "sunset-yoga", requireMinimumParticipants: false }), unlinked(), "succeeded");
    const result = await finalize("buyer", PAID);
    expect(result.status).toBe(200);
    expect(cancelEventAndRefund).not.toHaveBeenCalled();
  });
});

// ── The deadline: a minimum per day counts the whole day ────────────────────

function deadlineRun(progress: { current_participants: number; minimum_participants: number; mvg_met: boolean }, dayGroup: any) {
  const processMVGSuccess = vi.fn(async () => {});
  const processMVGFailure = vi.fn(async () => {});
  const run = routeFunction("processMVGExperienceDeadline", {
    storage: {
      getExperience: async () => ({ id: "exp-1", status: "approved", requireMinimumParticipants: true, mvgStatus: "pending", mvgDeadline: new Date("2026-12-14T06:00:00Z") }),
      getMVGProgress: async () => progress,
    },
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
    experiences: {}, eq: () => ({}),
    isMvgDeadlineDue,
    slotGroupProgress: vi.fn(async () => dayGroup),
    processMVGSuccess, processMVGFailure,
    MVG_DEADLINE_FAILURE_REASON: "deadline", MVG_PREPUBLICATION_FAILURE_REASON: "prepublication",
  }, undefined, "server/mvg-scheduler.ts");
  return { run, processMVGSuccess, processMVGFailure };
}

describe("the deadline of a slot time", () => {
  const now = new Date("2026-12-14T07:00:00Z");

  it("goes ahead when the day reached the minimum, though this time alone did not", async () => {
    const { run, processMVGSuccess, processMVGFailure } = deadlineRun(
      { current_participants: 1, minimum_participants: 4, mvg_met: false },
      { count: 4, minimum: 4, met: true, experienceIds: ["exp-1", "exp-2"] },
    );
    expect(await run("exp-1", now)).toBe("met");
    expect(processMVGSuccess).toHaveBeenCalledWith("exp-1");
    expect(processMVGFailure).not.toHaveBeenCalled();
  });

  it("is called off, holds released, when the day did not reach it", async () => {
    const { run, processMVGFailure } = deadlineRun(
      { current_participants: 3, minimum_participants: 4, mvg_met: false },
      { count: 3, minimum: 4, met: false, experienceIds: ["exp-1"] },
    );
    expect(await run("exp-1", now)).toBe("failed");
    expect(processMVGFailure).toHaveBeenCalledWith("exp-1", "deadline");
  });

  it("counts the event alone for any other event", async () => {
    const { run, processMVGSuccess } = deadlineRun({ current_participants: 6, minimum_participants: 6, mvg_met: true }, null);
    expect(await run("exp-1", now)).toBe("met");
    expect(processMVGSuccess).toHaveBeenCalled();
  });
});

// ── After a booking: the booking that reaches the minimum confirms the group ─

function afterBookingRun(count: number, pendingEvents: string[]) {
  const inserted: any[] = [];
  const processMVGSuccess = vi.fn(async () => {});
  const db = {
    insert: () => ({ values: (row: any) => ({ onConflictDoNothing: async () => { inserted.push(row); } }) }),
    select: () => ({ from: () => ({ where: async () => pendingEvents.map((id) => ({ id })) }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  };
  const run = routeFunction("afterBooking", {
    db, venueSlotBookings: {}, experiences: {}, and: () => ({}), eq: () => ({}), inArray: () => ({}),
    slotMinimum, timeOf: () => ({ start: "13:00", end: "14:00" }),
    groupEventIds: async () => ["exp-1", "exp-2"], peopleInEvents: async () => count, processMVGSuccess,
    refundIfDateCancelled: async () => false,
  }, undefined, "server/slotCheckout.ts");
  return { run, inserted, processMVGSuccess };
}

describe("after a booking of a slot time", () => {
  const booking = { id: "booking-1", userId: "buyer", status: "pending", ticketQuantity: 2, addonItems: [{ id: "coffee", name: "Coffee", unitPrice: 3, quantity: 1 }] };

  it("holds the spot on the slot, pointing at the event booking", async () => {
    const { run, inserted, processMVGSuccess } = afterBookingRun(2, []);
    const outcome = await run(found, booking, { mvgDeadline: "2026-12-14T09:00:00Z" });
    expect(inserted[0]).toMatchObject({ slotId: "slot-1", day: "2026-12-14", startTime: "13:00", endTime: "14:00", people: 2, status: "held", bookingId: "booking-1", experienceId: "exp-1" });
    expect(outcome).toMatchObject({ groupMet: false, count: 2, minimum: 4 });
    expect(processMVGSuccess).not.toHaveBeenCalled();
  });

  it("confirms every waiting event of the group once the minimum is reached", async () => {
    const { run, processMVGSuccess } = afterBookingRun(4, ["exp-1", "exp-2"]);
    const outcome = await run(found, booking, {});
    expect(outcome).toMatchObject({ groupMet: true, justMet: true, count: 4 });
    expect(processMVGSuccess.mock.calls.map((call: any[]) => call[0])).toEqual(["exp-1", "exp-2"]);
  });
});
