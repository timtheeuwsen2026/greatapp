import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import * as policy from "@shared/bookingCancellation";
import { eventFeeRates, bookingPlatformFeeCents } from "@shared/platformFees";
import { sumBookingTicketQuantity, calculateTicketDeductionCents } from "@shared/ticketDeduction";
import { routeFunction } from "../../tests/routeHarness";
import {
  createChargeAllocator,
  isExperiencePayoutEligible,
  isPayoutBooking,
  resolvePayoutGrossCents,
  sumBookingPayoutGrossCents,
  sumVenuePricedAddonCents,
} from "../payoutRules";

/**
 * A slot spot the participant cancelled without a refund (keepPaymentOnCancel,
 * Tim 122.4) is money kept, and the venue is paid for it. The gross a payout
 * is scheduled with (payment webhook, a cancellation, the minimum group) comes
 * from storage.getPaidBookings, so that must count it by the same rule as the
 * payout run (isPayoutBooking); otherwise the stored estimate reads low.
 */

const database = vi.hoisted(() => ({ rows: [] as any[], conditions: [] as any[] }));
vi.mock("../db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async (condition: any) => {
          database.conditions.push(condition);
          return database.rows;
        },
      }),
    }),
  },
}));

const { DatabaseStorage } = await import("../storage");
const storage = new DatabaseStorage();

const slotSpot = (overrides: Record<string, unknown> = {}) => ({
  id: `b-${Math.random().toString(36).slice(2, 8)}`, experienceId: "slot-event", status: "fully_paid",
  amount: "20.00", totalPrice: "20.00", ticketQuantity: 1, ticketPlatformFeePct: "15", addonPlatformFeePct: "0",
  platformFeeAmount: "4.00", platformFeeRule: "bands 4.00/spot", keepPaymentOnCancel: false, testPayment: false, disputedAt: null,
  ...overrides,
});

const paid = slotSpot();
const kept = slotSpot({ status: "cancelled", keepPaymentOnCancel: true });
const noShow = slotSpot({ attendanceStatus: "no_show" });
const left = [
  slotSpot({ status: "cancelled" }),
  slotSpot({ status: "refunded", keepPaymentOnCancel: true }),
  slotSpot({ testPayment: true }),
  slotSpot({ status: "cancelled", keepPaymentOnCancel: true, disputedAt: new Date() }),
];

beforeEach(() => {
  database.rows = [paid, kept, noShow, ...left];
  database.conditions = [];
});

const sqlOf = (condition: any) => new PgDialect().sqlToQuery(condition);

describe("storage.getPaidBookings", () => {
  it("returns the paid spots and the ones cancelled without a refund, never a refund, a test or a dispute", async () => {
    const rows = await storage.getPaidBookings("slot-event");
    expect(rows.map((row: any) => row.id)).toEqual([paid.id, kept.id, noShow.id]);
  });

  it("asks the database for kept cancellations as well as the paid statuses", async () => {
    await storage.getPaidBookings("slot-event");
    const query = sqlOf(database.conditions[0]);
    expect(query.sql).toContain('"bookings"."keep_payment_on_cancel" = $');
    expect(query.params).toEqual(expect.arrayContaining(["confirmed", "fully_paid", "deposit_paid", "cancelled", true]));
  });
});

describe("the stored gross matches the payout run", () => {
  function dryRun(rows: any[]) {
    const source = "server/payout-scheduler.ts";
    const experience = {
      id: "slot-event", title: "Reboot Bruc, Mon 9:00", creatorId: "venue-owner", linkedVenueId: "reboot",
      venueCompensationModel: "revenue_share", venueRevenueSharePct: "100.00", currency: "eur", status: "approved",
    };
    const payoutStorage = {
      getCreatorProfile: async () => ({ stripeAccountId: "owner-account" }),
      getExperience: async () => experience,
      getSplitRecipientsByExperience: async (): Promise<any[]> => [],
      getOtherActivePayoutForExperience: async () => null,
      updateScheduledPayout: async () => {},
      getScheduledPayoutById: async () => undefined,
      getUser: async () => null,
    };
    const resolveVenuePayoutAccount = async () => ({ stripeAccountId: "reboot-account", userId: "venue-owner" });
    let whereCount = 0;
    const db = { select: () => ({ from: () => ({
      limit: async () => [{ platformFeePercentage: 15 }],
      where: async () => (++whereCount === 1 ? rows : []),
    }) }) };
    const execute = routeFunction("executeExperiencePayout", {
      resolvePartnerPayoutAccount: async (_id: string, profile?: any) => profile,
      payoutEmailTarget: async () => null, formatPayoutAmount: (cents: number) => `€${(cents / 100).toFixed(2)}`,
      createChargeAllocator, chargeSourcesFor: async () => [], transferredForPayout: async () => 0,
      storage: payoutStorage, db, stripe: {},
      buildDefaultRecipients: routeFunction("buildDefaultRecipients", { storage: payoutStorage, resolveVenuePayoutAccount }, undefined, source),
      calculateSplitAmount: routeFunction("calculateSplitAmount", {}, undefined, source),
      eventFeeRates, bookingPlatformFeeCents, isExperiencePayoutEligible, isPayoutBooking, resolvePayoutGrossCents,
      sumBookingPayoutGrossCents, sumVenuePricedAddonCents, resolveVenuePayoutAccount, sumBookingTicketQuantity,
      calculateTicketDeductionCents, bookings: {}, platformSettings: {}, and: vi.fn(), eq: vi.fn(), inArray: vi.fn(),
      or: vi.fn(), isNull: vi.fn(), PAYABLE_BOOKING_STATUSES: ["confirmed", "fully_paid", "deposit_paid"],
      notificationService: { sendPayoutInitiatedEmail: vi.fn() },
    }, undefined, source);
    return execute("slot-event", "payout-1", 0, 0, { dryRun: true });
  }

  it("€20 paid, €20 kept, €20 no-show: both say €60, and the venue gets €48", async () => {
    const estimate = sumBookingPayoutGrossCents(await storage.getPaidBookings("slot-event"));
    const plan: any = await dryRun(database.rows);
    expect(estimate).toBe(6000);
    expect(plan.grossCents).toBe(estimate);
    expect(plan.platformFeeCents).toBe(1200);
    expect(plan.lines).toEqual([expect.objectContaining({ recipientType: "venue", amountCents: 4800 })]);
  });

  it("the payment webhook schedules the payout with the kept spot counted", async () => {
    const scheduleExperiencePayout = vi.fn(async () => {});
    const ensurePayoutScheduled = routeFunction("ensurePayoutScheduled", {
      storage: { getExperience: async () => ({ id: "slot-event", status: "approved", endDate: new Date("2026-12-28T09:00:00Z") }), getPaidBookings: (id: string) => storage.getPaidBookings(id) },
      isExperiencePayoutEligible, sumBookingPayoutGrossCents, scheduleExperiencePayout,
    }, undefined, "server/stripe-webhook.ts");
    await ensurePayoutScheduled("slot-event");
    expect(scheduleExperiencePayout).toHaveBeenCalledWith("slot-event", new Date("2026-12-28T09:00:00Z"), 6000);
  });

  it("a participant cancelling without a refund leaves the scheduled gross as it was", async () => {
    // After the cancel: one paid spot, and this one, now cancelled with the money kept.
    database.rows = [paid, kept];
    const scheduleExperiencePayout = vi.fn(async () => {});
    const settle = routeFunction("settleCancelledBooking", {
      updateCommissionStatus: vi.fn(async () => {}),
      storage: {
        releaseDiscountLinkRedemption: vi.fn(async () => {}),
        getScheduledPayoutByExperience: vi.fn(async () => ({ id: "payout-1", status: "pending" })),
        getPaidBookings: (id: string) => storage.getPaidBookings(id),
        getUser: vi.fn(async (id: string) => ({ id, email: `${id}@example.test`, firstName: "Ana", lastName: "Silva" })),
        getMVGProgress: vi.fn(async () => ({ current_participants: 1, minimum_participants: 0, mvg_met: true })),
        getExperienceParticipantAvatars: vi.fn(async () => []),
      },
      sumBookingPayoutGrossCents,
      PAYOUT_COUNTED_BOOKING_STATUSES: policy.PAYOUT_COUNTED_BOOKING_STATUSES,
      isExperiencePayoutEligible,
      scheduleExperiencePayout,
      notificationService: {
        sendBookingCancelledEmail: vi.fn(async () => ({ success: true })),
        sendBookingCancelledOrganiserEmail: vi.fn(async () => ({ success: true })),
      },
      formatCancellationAmount: policy.formatCancellationAmount,
      computeLifecycleStatus: routeFunction("computeLifecycleStatus", {}),
      broadcastMVGUpdate: vi.fn(),
    });
    const endDate = new Date("2026-12-28T09:00:00Z");
    await settle({
      booking: { ...kept, status: "fully_paid", userId: "attendee", ticketQuantity: 1 },
      experience: { id: "slot-event", title: "Reboot Bruc", status: "approved", price: "20.00", creatorId: "venue-owner", endDate, requireMinimumParticipants: false, mvgStatus: "pending" },
      outcome: "cancelled", amountReturned: 0, currency: "eur",
    });
    expect(scheduleExperiencePayout).toHaveBeenCalledWith("slot-event", endDate, 4000);
  });
});
