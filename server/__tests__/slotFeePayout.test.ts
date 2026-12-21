import { describe, expect, it, vi } from "vitest";
import { bookingClosedMessage } from "@shared/eventLifecycle";
import { countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise } from "@shared/groupCount";
import * as choices from "@shared/addonChoices";
import { getTicketAddon } from "@shared/ticketAddons";
import { eventFeeRates, feeSnapshotFromMetadata, bookingPlatformFeeCents } from "@shared/platformFees";
import { sumBookingTicketQuantity, calculateTicketDeductionCents } from "@shared/ticketDeduction";
import { depositAfterDiscount } from "@shared/discountLinks";
import {
  DEFAULT_SLOT_FEE_SETTINGS,
  normaliseBands,
  platformSlotFeeInputSchema,
  resolveSlotFeeSettings,
  slotFeeFor,
  venueSlotFeeInputSchema,
  type SlotFeeSettings,
} from "@shared/slotFees";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import {
  createChargeAllocator,
  isExperiencePayoutEligible,
  isPayoutBooking,
  resolvePayoutGrossCents,
  sumBookingPayoutGrossCents,
  sumVenuePricedAddonCents,
} from "../payoutRules";
import { summarizeCreatorEarnings } from "../creatorEarnings";
import { slotRouteDeps } from "../../tests/slotRouteDeps";

/**
 * Great's fee on venue slots (Tim, 122.1 and 122.8), end to end with Stripe
 * and the database replaced: the checkout writes the fee in money on the
 * booking, and the payout pays the venue the great price minus that fee for
 * every paid spot, no-shows and spots cancelled without a refund included.
 * Events keep their percentage.
 */

vi.mock("../db", () => ({ db: {} }));

const slotFees = await import("../slotFeeSettings");

const VENUE_AT_20_PERCENT = resolveSlotFeeSettings({ slotFeeType: "percent", slotFeePercent: "20.00" }, DEFAULT_SLOT_FEE_SETTINGS);

/** The fee the checkout writes on a slot booking, with these settings. */
async function feeOf(price: number, spots = 1, settings: SlotFeeSettings = DEFAULT_SLOT_FEE_SETTINGS) {
  return slotFees.slotFeeForBooking({ venueId: "reboot", pricePerSpot: price, spots }, async () => settings);
}

let nextId = 1;
/** A paid slot booking as the checkout writes it. */
async function slotBooking(price: number, overrides: Record<string, unknown> = {}, settings?: SlotFeeSettings, spots = 1) {
  const fee = await feeOf(price, spots, settings);
  const total = (price * spots).toFixed(2);
  return {
    id: `booking-${nextId++}`, status: "fully_paid", amount: total, totalPrice: total, ticketQuantity: spots,
    ticketPlatformFeePct: "15", addonPlatformFeePct: "0", attendanceStatus: "unknown", keepPaymentOnCancel: false,
    ...fee, ...overrides,
  };
}

// ── The payout ──────────────────────────────────────────────────────────────

const source = "server/payout-scheduler.ts";

/** The hidden event of a slot time (server/slotCheckout.ts): the venue is host and linked venue at 100%. */
const SLOT_EVENT = {
  id: "slot-event", title: "Reboot Bruc, Mon 9:00", creatorId: "venue-owner", linkedVenueId: "reboot",
  venueCompensationModel: "revenue_share", venueRevenueSharePct: "100.00", currency: "eur", status: "approved",
  requireMinimumParticipants: false, hiddenFromPublic: true,
};
/** An ordinary event with a venue on an 80% split: the regression case. */
const EVENT = {
  id: "event", title: "Run club", creatorId: "organiser", linkedVenueId: "cafe",
  venueCompensationModel: "revenue_share", venueRevenueSharePct: "80", creatorPct: "85", currency: "eur", status: "approved",
};

function payout(experience: any, rows: any[], options: { upfrontDeal?: boolean } = {}) {
  const storage = {
    getCreatorProfile: vi.fn(async (id: string) => ({ stripeAccountId: `${id}-account` })),
    getExperience: vi.fn(async () => experience),
    getSplitRecipientsByExperience: vi.fn(async (): Promise<any[]> => []),
    getOtherActivePayoutForExperience: vi.fn(async () => null),
    updateScheduledPayout: vi.fn(async (..._args: any[]) => {}),
    getScheduledPayoutById: vi.fn(async () => undefined),
    getUser: vi.fn(async () => null),
  };
  const resolveVenuePayoutAccount = vi.fn(async (venueId: string) => ({ stripeAccountId: `${venueId}-account`, userId: "venue-owner" }));
  const buildDefaultRecipients = routeFunction("buildDefaultRecipients", { storage, resolveVenuePayoutAccount }, undefined, source);
  const calculateSplitAmount = routeFunction("calculateSplitAmount", {}, undefined, source);
  const formatPayoutAmount = routeFunction("formatPayoutAmount", {}, undefined, source);
  let whereCount = 0;
  const db = {
    update: () => ({ set: () => ({ where: async () => {} }) }),
    select: () => ({ from: () => ({
      limit: async () => [{ platformFeePercentage: 15 }],
      // 1st: the event's bookings (the query narrows; isPayoutBooking decides). 2nd: partner commissions.
      where: async () => (++whereCount === 1 ? rows : []),
    }) }),
  };
  const stripe = { transfers: { create: vi.fn(async (args: any) => ({ id: `tr_${args.destination}_${args.amount}` })) } };
  const sendPayoutInitiatedEmail = vi.fn(async (_mail: any) => {});
  const execute = routeFunction("executeExperiencePayout", {
    resolvePartnerPayoutAccount: async (_id: string, profile?: any) => profile,
    payoutEmailTarget: async (_userId: string | null, type: string) => ({ email: `${type}@example.test` }),
    formatPayoutAmount, createChargeAllocator, chargeSourcesFor: async () => [], transferredForPayout: async () => 0,
    hasPaidUpfrontDeal: async () => !!options.upfrontDeal, FREE_EVENT_NO_PAYOUT: "Nothing to pay out",
    storage, db, stripe, buildDefaultRecipients, calculateSplitAmount, eventFeeRates, bookingPlatformFeeCents,
    isExperiencePayoutEligible, isPayoutBooking, resolvePayoutGrossCents, sumBookingPayoutGrossCents,
    sumVenuePricedAddonCents, resolveVenuePayoutAccount, sumBookingTicketQuantity, calculateTicketDeductionCents,
    bookings: {}, platformSettings: {}, and: vi.fn(), eq: vi.fn(), inArray: vi.fn(), or: vi.fn(), isNull: vi.fn(),
    PAYABLE_BOOKING_STATUSES: ["confirmed", "fully_paid", "deposit_paid"],
    notificationService: { sendPayoutInitiatedEmail },
  }, undefined, source);
  const run = async (presetGrossCents = 0) => {
    await execute(experience.id, "payout-1", presetGrossCents, 0);
    const completed = storage.updateScheduledPayout.mock.calls.at(-1)?.[1] as any;
    return {
      transfers: stripe.transfers.create.mock.calls.map(([t]: any[]) => [t.destination, t.amount]),
      feeCents: completed?.platformFeeAmountCents,
      grossCents: completed?.totalGrossAmountCents,
      status: completed?.status,
    };
  };
  const plan = () => execute(experience.id, "payout-1", 0, 0, { dryRun: true });
  return { run, plan, sendPayoutInitiatedEmail, stripe };
}

describe("the venue is paid the great price minus Great's fee (122.8)", () => {
  it("€20 slot: fee €4, venue €16", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(20)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 1600]], feeCents: 400, grossCents: 2000 });
  });

  it("€10 slot: fee €2, venue €8", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(10)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 800]], feeCents: 200 });
  });

  it("€35 slot: fee €6, venue €29", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(35)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 2900]], feeCents: 600 });
  });

  it("a venue set to 20% in admin: €20 slot gives fee €4, venue €16", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(20, {}, VENUE_AT_20_PERCENT)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 1600]], feeCents: 400 });
  });

  it("charges the band fee per spot: 3 spots at €20 give fee €12, venue €48", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(20, {}, undefined, 3)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 4800]], feeCents: 1200 });
  });

  it("pays a no-show like any paid spot: venue still €16", async () => {
    const noShow = await slotBooking(20, { attendanceStatus: "no_show" });
    const result = await payout(SLOT_EVENT, [noShow]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 1600]], feeCents: 400 });
  });

  it("pays a spot the participant cancelled without a refund (keepPaymentOnCancel)", async () => {
    const kept = await slotBooking(20, { status: "cancelled", keepPaymentOnCancel: true });
    const result = await payout(SLOT_EVENT, [kept, await slotBooking(20)]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 3200]], feeCents: 800, grossCents: 4000 });
  });

  it("does not pay a refunded spot, nor a normal cancellation, nor a test payment", async () => {
    const rows = [
      await slotBooking(20),
      await slotBooking(20, { status: "refunded", keepPaymentOnCancel: true }),
      await slotBooking(20, { status: "cancelled" }),
      await slotBooking(20, { testPayment: true }),
    ];
    const result = await payout(SLOT_EVENT, rows).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 1600]], feeCents: 400, grossCents: 2000 });
  });

  it("pay what you want, €1 a spot: the fee is the €1, the venue gets €0 and nothing is sent", async () => {
    const pwyw = await slotBooking(1);
    expect(pwyw).toMatchObject({ platformFeeAmount: "1.00" });
    const result = await payout(SLOT_EVENT, [pwyw]).run();
    expect(result).toMatchObject({ transfers: [], feeCents: 100, grossCents: 100 });
  });

  it("pay what you want, three people pay €1.00 together with €2 per booking: fee €1.00, the venue €0", async () => {
    const together = await slotBooking(1 / 3, {}, { ...DEFAULT_SLOT_FEE_SETTINGS, unit: "booking" }, 3);
    expect(together).toMatchObject({ amount: "1.00", platformFeeAmount: "1.00" });
    const result = await payout(SLOT_EVENT, [together]).run();
    expect(result).toMatchObject({ transfers: [], feeCents: 100, grossCents: 100 });
  });

  it("takes no fee from the venue's add-ons: €20 spot plus a €3 coffee pays the venue €3 and €16", async () => {
    const withCoffee = await slotBooking(20, {
      amount: "23.00", totalPrice: "23.00", addonTotal: "3.00",
      addonItems: [{ id: "coffee", name: "Coffee", unitPrice: 3, quantity: 1, total: 3, venueAmount: 3 }],
    });
    const result = await payout(SLOT_EVENT, [withCoffee]).run();
    expect(result).toMatchObject({ transfers: [["reboot-account", 300], ["reboot-account", 1600]], feeCents: 400, grossCents: 2300 });
  });

  it("tells the venue how its share was reached", async () => {
    const harness = payout(SLOT_EVENT, [await slotBooking(20)]);
    await harness.run();
    expect(harness.sendPayoutInitiatedEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: "venue@example.test",
      payoutAmount: "€16.00",
      breakdown: ["Spots €20.00", "Great's fee −€4.00", "Your share €16.00"],
    }));
  });

  it("shows admin the same numbers, with the slot fee rule instead of a percentage of tickets", async () => {
    const plan: any = await payout(SLOT_EVENT, [await slotBooking(20), await slotBooking(10)]).plan();
    expect(plan).toMatchObject({ eligible: true, grossCents: 3000, platformFeeCents: 600 });
    expect(plan.lines).toEqual([expect.objectContaining({ recipientType: "venue", amountCents: 2400, accountReady: true })]);
    expect(plan.ticketFeePct).toBeUndefined();
    expect(plan.slotFeeRules).toEqual(["bands 4.00/spot", "bands 2.00/spot"]);
  });

  it("tells admin a pay-what-you-want fee was capped at what was paid, not the band's €2", async () => {
    const plan: any = await payout(SLOT_EVENT, [await slotBooking(1)]).plan();
    expect(plan).toMatchObject({ grossCents: 100, platformFeeCents: 100 });
    expect(plan.slotFeeRules).toEqual(["bands 2.00/spot capped"]);
  });
});

describe("events keep their percentage (regression)", () => {
  it("a €20 event ticket with a venue on 80%: fee €3 (15%), venue €16, organiser €1", async () => {
    const ticket = { id: "event-booking", status: "fully_paid", amount: "20.00", totalPrice: "20.00", ticketQuantity: 1,
      ticketPlatformFeePct: "15", addonPlatformFeePct: "0" };
    const harness = payout(EVENT, [ticket]);
    const result = await harness.run();
    expect(result).toMatchObject({ transfers: [["cafe-account", 1600], ["organiser-account", 100]], feeCents: 300, grossCents: 2000 });
    const plan: any = await payout(EVENT, [ticket]).plan();
    expect(plan.ticketFeePct).toBe(15);
    expect(plan.slotFeeRules).toBeUndefined();
  });
});

describe("which bookings are paid out", () => {
  it.each([
    [{ status: "fully_paid" }, true],
    [{ status: "confirmed" }, true],
    [{ status: "deposit_paid" }, true],
    [{ status: "fully_paid", attendanceStatus: "no_show" }, true],
    [{ status: "cancelled", keepPaymentOnCancel: true }, true],
    [{ status: "cancelled", keepPaymentOnCancel: false }, false],
    [{ status: "refunded", keepPaymentOnCancel: true }, false],
    [{ status: "pending" }, false],
    [{ status: "failed" }, false],
    [{ status: "fully_paid", testPayment: true }, false],
    [{ status: "cancelled", keepPaymentOnCancel: true, disputedAt: "2026-12-20" }, false],
  ])("%o → %s", (booking, expected) => {
    expect(isPayoutBooking(booking as any)).toBe(expected);
  });
});

describe("the fee helpers read the stored amount", () => {
  it("takes the stored fee over the percentage, and never more than the ticket money", () => {
    expect(bookingPlatformFeeCents({ totalPrice: "20.00", ticketPlatformFeePct: "15", platformFeeAmount: "4.00" })).toBe(400);
    expect(bookingPlatformFeeCents({ totalPrice: "20.00", ticketPlatformFeePct: "15" })).toBe(300);
    // €3 coffee from the venue's catalog: no fee on it, and the fee cannot reach into it.
    expect(bookingPlatformFeeCents({ totalPrice: "4.00", addonTotal: "3.00", platformFeeAmount: "2.00" })).toBe(100);
  });

  it("counts the venue's money the same way: €16 on a €20 spot, kept cancellations in, refunds out", async () => {
    const experience = { ...SLOT_EVENT };
    const rows = [
      { ...(await slotBooking(20)), experience },
      { ...(await slotBooking(20, { status: "cancelled", keepPaymentOnCancel: true })), experience },
      { ...(await slotBooking(20, { status: "refunded" })), experience },
    ];
    const { summary } = summarizeCreatorEarnings(rows as any, { defaultPlatformFeePct: 15 });
    expect(summary).toMatchObject({ bookingsCount: 2, totalGross: 40, totalPlatformFees: 8, totalSpaceShare: 32, totalEarnings: 0 });
  });
});

// ── The checkout ────────────────────────────────────────────────────────────

const SLOT = { id: "slot-1", venueId: "reboot", title: "Morning class", spots: 9, pricePerPerson: "20", currency: "EUR", ticketType: "paid", minPeople: null };
const found = { link: { slotId: "slot-1", day: "2026-12-28", startTime: "09:00", experienceId: "slot-event" }, slot: SLOT };
const TICKET = { id: "slot", ticketName: "09:00 to 10:00", pricingMode: "fixed", pricePerPerson: 20, depositPerPerson: 0, ticketCapacity: 9 };
const PWYW_TICKET = { id: "slot", ticketName: "09:00 to 10:00", pricingMode: "pwyw", pricePerPerson: 0, minPrice: 0, suggestedPrice: 20, depositPerPerson: 0, ticketCapacity: 9 };

function slotEventsOf(slot: any) {
  return {
    forExperience: vi.fn(async () => slot),
    holdsCard: vi.fn(() => false),
    afterBooking: vi.fn(async () => ({ groupMet: true, justMet: false, count: 0, minimum: null, deadline: null })),
    bookingMessage: vi.fn(() => null),
    // The cut-off and cancelled-date gate at payment (122.3); open here.
    closedMessage: vi.fn(async () => null),
    // The refund policy (122.4): accepted here, nothing to stamp.
    checkoutRefusal: vi.fn(() => null),
    checkoutMetadata: vi.fn(() => ({})),
    bookingPolicy: vi.fn(() => ({ ok: true, fields: { refundPolicy: "non_refundable", refundHours: null, policyAcceptedAt: null } })),
  };
}

function checkoutEvent(ticket: any = TICKET) {
  return { id: "slot-event", currency: "eur", ticketPlatformFeePct: "15", addonPlatformFeePct: "0", ticketSkus: [ticket], requireMinimumParticipants: false, mvgStatus: "pending" };
}

/** The checkout with the venue's fee settings in place of the database. */
const feeDeps = (settings: SlotFeeSettings = DEFAULT_SLOT_FEE_SETTINGS) => ({
  slotBookingFee: (venueId: string, price: number, spots: number) => slotFees.slotBookingFee(venueId, price, spots, async () => settings),
  slotFeeForBooking: (input: any) => slotFees.slotFeeForBooking(input, async () => settings),
  slotFeeMetadata: slotFees.slotFeeMetadata,
});

function intentRoute(event: any, slot: any, settings?: SlotFeeSettings) {
  const create = vi.fn(async (_data: any) => ({ id: "pi_1", client_secret: "pi_1_secret" }));
  const route = routeFunction("/api/create-payment-intent", { ...slotRouteDeps,
    slotEvents: slotEventsOf(slot), ...feeDeps(settings), bookingClosedMessage, getOrCreateStripeCustomer: vi.fn(async () => "cus_buyer"),
    ...choices, getTicketAddon, eventFeeRates, depositAfterDiscount,
    stripe: { paymentIntents: { create } },
    storage: { getExperience: async () => event, getAcceptedVenueContractForExperience: async () => null },
    parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    hasExperiencePassed: () => false, getAvailableTicketQuantity: async () => 9,
    getSoldAddonQuantity: async () => 0, resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }),
    getDepositSchedule: () => ({ available: false }), getStripeMinimumChargeMinorUnits: () => 50,
  }, "post");
  return { route, create };
}

function bookingFunction(event: any, slot: any, metadata: Record<string, string>, amountCents: number, settings?: SlotFeeSettings) {
  const createBooking = vi.fn(async (data: any, _options?: any) => ({ id: "booking-1", userId: "buyer", ...data }));
  const intent = { id: "pi_1", status: "succeeded", amount: amountCents, currency: "eur", metadata };
  const stripe = { paymentIntents: { create: vi.fn(), retrieve: vi.fn(async () => intent), capture: vi.fn(async () => intent) } };
  const storage = {
    getBookingByPaymentIntent: async () => null, getExperience: async () => event,
    getUser: async () => null, createBooking, getBookingsByExperience: async () => [],
    createExperienceMessage: async () => {}, getExperiencePartner: async () => null,
    getPromoterExperienceByShareToken: async () => null, getEventPartnerTracking: async () => null,
  };
  const finalize = routeFunction("createBookingForUser", { ...slotRouteDeps,
    slotEvents: slotEventsOf(slot), ...feeDeps(settings), bookingClosedMessage, countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise,
    remindPayoutAccountSetup: vi.fn(async () => 0), completeMVGSuccess: vi.fn(async () => {}),
    ...choices, eventFeeRates, feeSnapshotFromMetadata, depositAfterDiscount, storage, stripe,
    ensureBookingAccount: async (id: string) => id, parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    getAvailableTicketQuantity: async () => 9, getSoldAddonQuantity: async () => 0,
    resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }), getDepositSchedule: () => ({ available: false }),
    randomBytes: () => ({ toString: () => "qr-token" }), sumBookingTicketQuantity,
    sendBookingNotificationsAfterPayment: vi.fn(async () => {}), hasExperiencePassed: () => false,
    broadcastMVGUpdate: () => {}, recordAttendanceUnlocks: async () => {}, ensurePayoutScheduled: async () => {},
  });
  return { finalize, createBooking };
}

const BASE_METADATA = { experienceId: "slot-event", userId: "buyer", ticketSkuId: "slot", ticketQuantity: "1", unitPrice: "20", ticketPlatformFeePct: "15", addonPlatformFeePct: "0" };
const PAID = { experienceId: "slot-event", ticketSkuId: "slot", ticketQuantity: 1, paymentType: "full", amount: 20, stripePaymentIntentId: "pi_1" };

describe("the checkout of a slot writes Great's fee (122.1)", () => {
  it("stamps the fee on the payment: €20 → €4; the participant is charged €20 and nothing on top", async () => {
    const { route, create } = intentRoute(checkoutEvent(), found);
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "slot-event", ticketSkuId: "slot", ticketQuantity: 1 } }, response);
    expect(response.statusCode).toBe(200);
    expect(create.mock.calls[0][0]).toMatchObject({ amount: 2000, metadata: { slotFeeAmount: "4.00", slotFeeRule: "bands 4.00/spot" } });
  });

  it("stamps the venue's own fee: 20% of a €20 slot is €4", async () => {
    const { route, create } = intentRoute(checkoutEvent(), found, VENUE_AT_20_PERCENT);
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "slot-event", ticketSkuId: "slot", ticketQuantity: 2 } }, routeResponse());
    expect(create.mock.calls[0][0]).toMatchObject({ amount: 4000, metadata: { slotFeeAmount: "8.00", slotFeeRule: "percent 20%" } });
  });

  it("pay what you want, €1.00 for three people with €2 per booking: the fee is the €1.00 paid, not 3 × 33 cents", async () => {
    const perBooking = { ...DEFAULT_SLOT_FEE_SETTINGS, unit: "booking" as const };
    expect(await feeOf(1 / 3, 3, perBooking)).toMatchObject({ platformFeeAmount: "1.00" });
    // The fee stamped on the payment is capped at the booking's real total too.
    const stamped = await slotFees.slotFeeForBooking({
      venueId: "reboot", pricePerSpot: 0.3333, spots: 3, metadata: { slotFeeAmount: "2.00", slotFeeRule: "bands 2.00/booking" },
    }, async () => perBooking);
    expect(stamped.platformFeeAmount).toBe("1.00");
    expect(stamped.platformFeeRule).toBe("bands 2.00/booking capped");
  });

  it("pay what you want: €1 a spot gives a fee of €1, never more than was paid", async () => {
    const { route, create } = intentRoute(checkoutEvent(PWYW_TICKET), found);
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "slot-event", ticketSkuId: "slot", ticketQuantity: 1, userPrice: 1 } }, routeResponse());
    expect(create.mock.calls[0][0]).toMatchObject({ amount: 100, metadata: { slotFeeAmount: "1.00" } });
  });

  it("stamps nothing on an event's payment", async () => {
    const { route, create } = intentRoute(checkoutEvent(), null);
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "slot-event", ticketSkuId: "slot", ticketQuantity: 1 } }, routeResponse());
    expect(create.mock.calls[0][0].metadata.slotFeeAmount).toBeUndefined();
  });

  it("writes the fee on the booking: €4 for a €20 spot", async () => {
    const { finalize, createBooking } = bookingFunction(checkoutEvent(), found, BASE_METADATA, 2000);
    const result = await finalize("buyer", PAID);
    expect(result.status).toBe(200);
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({
      totalPrice: "20", platformFeeAmount: "4.00", platformFeeRule: "bands 4.00/spot",
    }), expect.anything());
  });

  it("keeps the fee the payment was made under when admin changed it meanwhile", async () => {
    const stamped = { ...BASE_METADATA, slotFeeAmount: "3.00", slotFeeRule: "fixed 3.00/spot" };
    const { finalize, createBooking } = bookingFunction(checkoutEvent(), found, stamped, 2000, VENUE_AT_20_PERCENT);
    await finalize("buyer", PAID);
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ platformFeeAmount: "3.00", platformFeeRule: "fixed 3.00/spot" }), expect.anything());
  });

  it("writes no fee amount on an event booking: it keeps its percentage", async () => {
    const { finalize, createBooking } = bookingFunction(checkoutEvent(), null, BASE_METADATA, 2000);
    await finalize("buyer", PAID);
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ platformFeeAmount: null, ticketPlatformFeePct: "15" }), expect.anything());
  });
});

// ── Admin: the fee settings ─────────────────────────────────────────────────

const settingsSource = "server/slotFeeSettings.ts";

function venueFeeRoute(isAdmin: boolean) {
  const writes: any[] = [];
  let row: any = { id: "reboot", name: "Reboot Bruc", slotFeeType: null, slotFeePercent: null, slotFeeFixed: null, slotFeeBands: null };
  const db = { update: () => ({ set: (values: any) => ({ where: async () => { writes.push(values); row = { ...row, ...values }; } }) }) };
  const route = routeFunction("/api/admin/venues/:id/slot-fee", {
    deps: { isAuthenticated: () => undefined, isAdmin: async () => isAdmin },
    db, venues: { id: "id" }, eq: () => ({}),
    venueSlotFeeInputSchema, normaliseBands, resolveSlotFeeSettings,
    venueFeeRow: async () => row,
    platformSlotFees: async () => DEFAULT_SLOT_FEE_SETTINGS,
    venueOwnSlotFee: slotFees.venueOwnSlotFee,
    slotFeeExample: slotFees.slotFeeExample,
  }, "put", settingsSource);
  return { route, writes };
}

describe("admin sets a venue's fee", () => {
  it("is for admins only", async () => {
    const { route, writes } = venueFeeRoute(false);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "percent", percent: 20 } }, response);
    expect(response.statusCode).toBe(403);
    expect(writes).toEqual([]);
  });

  it("refuses a percentage without a number", async () => {
    const { route } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "percent" } }, response);
    expect(response.statusCode).toBe(400);
  });

  it("refuses an empty percentage instead of saving 0%", async () => {
    const { route, writes } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "percent", percent: "" } }, response);
    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Fill in the percentage.");
    expect(writes).toEqual([]);
  });

  it("refuses empty band prices and fees, and two bands up to the same price", async () => {
    for (const bands of [
      [{ maxPrice: "", fee: 2 }, { maxPrice: null, fee: 6 }],
      [{ maxPrice: 15, fee: "" }, { maxPrice: null, fee: 6 }],
      [{ maxPrice: 15, fee: 2 }, { maxPrice: 15, fee: 4 }, { maxPrice: null, fee: 6 }],
    ]) {
      const { route, writes } = venueFeeRoute(true);
      const response = routeResponse();
      await route({ params: { id: "reboot" }, body: { type: "bands", bands } }, response);
      expect(response.statusCode).toBe(400);
      expect(writes).toEqual([]);
    }
  });

  it("price bands with no bands of its own use the platform bands", async () => {
    const { route, writes } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "bands", bands: [] } }, response);
    expect(response.statusCode).toBe(200);
    expect(writes[0]).toMatchObject({ slotFeeType: "bands", slotFeeBands: null });
    expect(response.body.resolved.bands).toEqual(DEFAULT_SLOT_FEE_SETTINGS.bands);
  });

  it("sets 20% and shows the example: A €20 slot: fee €4, venue gets €16", async () => {
    const { route, writes } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "percent", percent: 20 } }, response);
    expect(response.statusCode).toBe(200);
    expect(writes[0]).toMatchObject({ slotFeeType: "percent", slotFeePercent: "20.00", slotFeeFixed: null, slotFeeBands: null });
    expect(response.body.example).toBe("A €20 slot: fee €4, venue gets €16");
    expect(response.body.resolved).toMatchObject({ type: "percent", percent: 20, unit: "spot" });
  });

  it("sets its own bands, sorted, the open band last", async () => {
    const { route, writes } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: "bands", bands: [{ maxPrice: null, fee: 5 }, { maxPrice: 25, fee: 3 }] } }, response);
    expect(response.statusCode).toBe(200);
    expect(writes[0].slotFeeBands).toEqual([{ maxPrice: 25, fee: 3 }, { maxPrice: null, fee: 5 }]);
    expect(response.body.example).toBe("A €20 slot: fee €3, venue gets €17");
  });

  it("puts the venue back on the platform default", async () => {
    const { route, writes } = venueFeeRoute(true);
    const response = routeResponse();
    await route({ params: { id: "reboot" }, body: { type: null } }, response);
    expect(writes[0]).toMatchObject({ slotFeeType: null, slotFeePercent: null, slotFeeFixed: null, slotFeeBands: null });
    expect(response.body.example).toBe("A €20 slot: fee €4, venue gets €16");
  });
});

describe("admin sets the platform default", () => {
  function platformRoute() {
    const writes: any[] = [];
    const db = {
      select: () => ({ from: () => ({ limit: async () => [{ id: "platform_settings" }] }) }),
      update: () => ({ set: (values: any) => ({ where: async () => { writes.push(values); } }) }),
      insert: () => ({ values: async () => {} }),
    };
    const route = routeFunction("/api/admin/slot-fees", {
      deps: { isAuthenticated: () => undefined, isAdmin: async () => true },
      db, platformSettings: { id: "id" }, eq: () => ({}),
      platformSlotFeeInputSchema, normaliseBands,
      platformSlotFees: async () => DEFAULT_SLOT_FEE_SETTINGS,
      slotFeeExample: slotFees.slotFeeExample,
    }, "put", settingsSource);
    return { route, writes };
  }

  it("saves type, amounts, bands and unit", async () => {
    const { route, writes } = platformRoute();
    const response = routeResponse();
    await route({ body: { type: "fixed", percent: 20, fixed: 3.5, bands: [{ maxPrice: 14.99, fee: 2 }, { maxPrice: null, fee: 6 }], unit: "booking" } }, response);
    expect(response.statusCode).toBe(200);
    expect(writes[0]).toMatchObject({ slotFeeType: "fixed", slotFeePercent: "20.00", slotFeeFixed: "3.50", slotFeeUnit: "booking",
      slotFeeBands: [{ maxPrice: 14.99, fee: 2 }, { maxPrice: null, fee: 6 }] });
  });

  it("saves only the chosen type's amount: what the form hid keeps what was saved", async () => {
    const { route, writes } = platformRoute();
    const response = routeResponse();
    await route({ body: { type: "bands", bands: [{ maxPrice: 20, fee: 3 }, { maxPrice: null, fee: 5 }], unit: "booking" } }, response);
    expect(response.statusCode).toBe(200);
    expect(writes[0]).toMatchObject({ slotFeeType: "bands", slotFeePercent: "20.00", slotFeeFixed: "4.00", slotFeeUnit: "booking",
      slotFeeBands: [{ maxPrice: 20, fee: 3 }, { maxPrice: null, fee: 5 }] });

    const percent = platformRoute();
    await percent.route({ body: { type: "percent", percent: 15 } }, routeResponse());
    expect(percent.writes[0]).toMatchObject({ slotFeeType: "percent", slotFeePercent: "15.00", slotFeeFixed: "4.00", slotFeeUnit: "spot",
      slotFeeBands: DEFAULT_SLOT_FEE_SETTINGS.bands });
  });

  it("refuses a type without its own amount", async () => {
    const { route, writes } = platformRoute();
    const response = routeResponse();
    await route({ body: { type: "percent", unit: "spot" } }, response);
    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Fill in the percentage.");
    expect(writes).toEqual([]);
  });

  it("refuses an empty percentage and two bands up to the same price", async () => {
    for (const body of [
      { ...DEFAULT_SLOT_FEE_SETTINGS, percent: "" },
      { ...DEFAULT_SLOT_FEE_SETTINGS, bands: [{ maxPrice: 15, fee: 2 }, { maxPrice: 15, fee: 4 }, { maxPrice: null, fee: 6 }] },
    ]) {
      const { route, writes } = platformRoute();
      const response = routeResponse();
      await route({ body }, response);
      expect(response.statusCode).toBe(400);
      expect(writes).toEqual([]);
    }
  });

  it("refuses two open-ended bands", async () => {
    const { route, writes } = platformRoute();
    const response = routeResponse();
    await route({ body: { type: "bands", percent: 20, fixed: 4, bands: [{ maxPrice: null, fee: 2 }, { maxPrice: null, fee: 6 }], unit: "spot" } }, response);
    expect(response.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });
});

it("the starting bands give Tim's three examples", () => {
  expect([10, 20, 35].map((price) => slotFeeFor(price, 1, DEFAULT_SLOT_FEE_SETTINGS).fee)).toEqual([2, 4, 6]);
});

describe("a payout row written before every booking went back pays nothing", () => {
  it("a slot time whose one booking was refunded since: no transfer, the row is cancelled", async () => {
    const refunded = await slotBooking(20, { status: "refunded" });
    const result = await payout(SLOT_EVENT, [refunded]).run(2000);
    expect(result).toMatchObject({ transfers: [], grossCents: 0, status: "cancelled" });
  });

  it("a slot time whose one booking is disputed: no transfer", async () => {
    const disputed = await slotBooking(20, { disputedAt: new Date("2027-01-02T10:00:00Z") });
    const result = await payout(SLOT_EVENT, [disputed]).run(2000);
    expect(result).toMatchObject({ transfers: [], grossCents: 0, status: "cancelled" });
  });

  it("an event whose bookings were all refunded since: no transfer", async () => {
    const result = await payout(EVENT, []).run(2000);
    expect(result).toMatchObject({ transfers: [], grossCents: 0, status: "cancelled" });
  });

  it("an event a venue paid for upfront still pays its stored total without bookings", async () => {
    const result = await payout(EVENT, [], { upfrontDeal: true }).run(2000);
    expect(result.status).toBe("completed");
    expect(result.grossCents).toBe(2000);
    expect(result.transfers.length).toBeGreaterThan(0);
  });

  it("bookings that still count are paid from the bookings, whatever the stored total says", async () => {
    const result = await payout(SLOT_EVENT, [await slotBooking(20)]).run(6000);
    expect(result).toMatchObject({ transfers: [["reboot-account", 1600]], feeCents: 400, grossCents: 2000 });
  });
});
