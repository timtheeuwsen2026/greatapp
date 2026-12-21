import { describe, expect, it } from "vitest";
import { isPayoutBooking } from "../server/payoutRules";
import { DEFAULT_SLOT_FEE_SETTINGS, resolveSlotFeeSettings } from "./slotFees";
import {
  formatFeeBands,
  moneyAmount,
  slotBookingCounts,
  slotBookingMoney,
  slotMoneyLine,
  slotMoneyTotals,
  slotOrdersWithMoney,
  slotPayout,
} from "./slotPayout";
import type { OpenSlot } from "./venueOpenSlots";

// Tim, point 122.8: "For every slot and every booking the venue dashboard
// shows: great price, fee, amount the venue receives." The Schedule's estimate
// used a hard-coded 15%; it now uses the venue's own fee (122.1).

const slot = (overrides: Partial<OpenSlot> = {}): OpenSlot => ({
  id: "s1",
  venueId: "reboot",
  title: "Morning HIIT",
  weekdays: ["thu"],
  startTime: "18:00",
  endTime: "19:00",
  spots: 9,
  pricePerPerson: "20.00",
  currency: "EUR",
  openTo: ["bookings"],
  startsOn: "2027-01-07",
  repeatWeeks: 1,
  status: "published",
  ticketType: "paid",
  priceUnit: "person",
  ...overrides,
});

describe("the Schedule's line per slot uses the venue's fee (122.8)", () => {
  it("€20 on the platform bands: fee €4, the venue receives €16", () => {
    const payout = slotPayout(slot(), { feeSettings: DEFAULT_SLOT_FEE_SETTINGS });
    expect(payout).toMatchObject({ price: 20, fee: 4, perBooking: 16 });
    expect(payout.line).toBe("Great price €20 · Great's fee €4 · You receive €16 per person · paid out 1 day after the session");
  });

  it("a venue at 20% in admin: €20 gives €4 and €16", () => {
    const venue = resolveSlotFeeSettings({ slotFeeType: "percent", slotFeePercent: "20.00" }, DEFAULT_SLOT_FEE_SETTINGS);
    expect(slotPayout(slot(), { feeSettings: venue })).toMatchObject({ fee: 4, perBooking: 16 });
  });

  it("€35 on the bands: fee €6, the venue receives €29", () => {
    expect(slotPayout(slot({ pricePerPerson: 35 }), { feeSettings: DEFAULT_SLOT_FEE_SETTINGS }).line)
      .toBe("Great price €35 · Great's fee €6 · You receive €29 per person · paid out 1 day after the session");
  });

  it("is not the old 15% estimate", () => {
    expect(slotPayout(slot()).line).not.toContain("€17");
  });

  it("a venue with a fixed fee once per booking says so", () => {
    const fixed = { ...DEFAULT_SLOT_FEE_SETTINGS, type: "fixed" as const, fixed: 3, unit: "booking" as const };
    expect(slotPayout(slot(), { feeSettings: fixed }).line)
      .toBe("Great price €20 · Great's fee €3 · You receive €17 for one person (Great's fee is once per booking) · paid out 1 day after the session");
  });

  it("pay what you want: what each person pays minus the venue's fee", () => {
    const pwyw = slot({ ticketType: "pwyw", pricePerPerson: null });
    const percent = resolveSlotFeeSettings({ slotFeeType: "percent", slotFeePercent: 20 }, DEFAULT_SLOT_FEE_SETTINGS);
    expect(slotPayout(pwyw, { feeSettings: percent }).line)
      .toBe("You receive 80% of what each person pays (Great's fee 20%) · paid out 1 day after the session");
    expect(slotPayout(pwyw, { feeSettings: { ...DEFAULT_SLOT_FEE_SETTINGS, type: "fixed", fixed: 4 } }).line)
      .toBe("You receive what each person pays, minus Great's fee of €4 per person · paid out 1 day after the session");
    expect(formatFeeBands(DEFAULT_SLOT_FEE_SETTINGS.bands)).toBe("€2 up to €14.99, €4 up to €30, €6 above €30");
  });

  it("says €0, not Free, for a zero amount", () => {
    expect(moneyAmount(0)).toBe("€0");
    expect(moneyAmount(16.5)).toBe("€16.50");
  });
});

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: "b1",
  status: "confirmed",
  cancelledAt: null,
  ticketQuantity: 1,
  amount: "20.00",
  totalPrice: "20.00",
  addonTotal: "0.00",
  addonItems: null,
  ticketPlatformFeePct: "15.00",
  platformFeeAmount: null,
  ...overrides,
});

describe("the venue's money per slot booking (122.8)", () => {
  it("uses the fee written at checkout", () => {
    expect(slotBookingMoney(booking({ platformFeeAmount: "4.00" }))).toMatchObject({
      paid: 20, fee: 4, venueAmount: 16, addons: 0, spots: 1, counts: true, feeFrom: "checkout",
    });
  });

  it("older bookings without it: from the booking's ticket fee percentage, as the payout did", () => {
    expect(slotBookingMoney(booking())).toMatchObject({ paid: 20, fee: 3, venueAmount: 17, feeFrom: "percent" });
    expect(slotBookingMoney(booking({ ticketPlatformFeePct: "10.00" }))).toMatchObject({ fee: 2, venueAmount: 18 });
  });

  it("two spots, and the venue's add-ons in full with no fee on them", () => {
    const money = slotBookingMoney(booking({
      ticketQuantity: 2,
      amount: "42.50",
      totalPrice: "42.50",
      addonTotal: "2.50",
      addonItems: [{ name: "Coffee", quantity: 1, total: 2.5, venueAmount: 2.5, markup: 0 }],
      platformFeeAmount: "8.00",
    }));
    expect(money).toMatchObject({ paid: 40, fee: 8, venueAmount: 34.5, addons: 2.5, spots: 2 });
    // Without the stored fee, the add-on from the venue's own catalog is still fee-free.
    expect(slotBookingMoney(booking({
      amount: "22.50",
      totalPrice: "22.50",
      addonTotal: "2.50",
      addonItems: [{ name: "Coffee", quantity: 1, total: 2.5, venueAmount: 2.5, markup: 0 }],
    }))).toMatchObject({ paid: 20, fee: 3, venueAmount: 19.5 });
  });

  it("counts paid spots and no-shows, and a cancellation without refund; not tests, refunds or held cards", () => {
    expect(slotBookingCounts(booking())).toBe(true);
    expect(slotBookingCounts(booking({ attendanceStatus: "no_show" } as any))).toBe(true);
    expect(slotBookingCounts(booking({ status: "cancelled", cancelledAt: "2027-01-06T10:00:00Z", keepPaymentOnCancel: true }))).toBe(true);
    expect(slotBookingCounts(booking({ status: "cancelled", cancelledAt: "2027-01-06T10:00:00Z" }))).toBe(false);
    expect(slotBookingCounts(booking({ status: "refunded" }))).toBe(false);
    expect(slotBookingCounts(booking({ testPayment: true }))).toBe(false);
    expect(slotBookingCounts(booking({ status: "pending" }))).toBe(false);
  });

  it("leaves out a booking disputed with the bank, as the payout does", () => {
    expect(slotBookingCounts(booking({ disputedAt: "2027-01-08T10:00:00Z" }))).toBe(false);
    expect(slotBookingCounts(booking({ status: "cancelled", cancelledAt: "2027-01-06T10:00:00Z", keepPaymentOnCancel: true, disputedAt: new Date() }))).toBe(false);
    // The same rule as the payout's own.
    for (const row of [
      booking(),
      booking({ disputedAt: "2027-01-08T10:00:00Z" }),
      booking({ testPayment: true }),
      booking({ status: "cancelled", cancelledAt: "2027-01-06T10:00:00Z", keepPaymentOnCancel: true }),
      booking({ status: "refunded" }),
    ]) {
      expect(slotBookingCounts(row)).toBe(isPayoutBooking(row as any));
    }
  });

  it("totals a time over what counts, and says it in a line", () => {
    const list = [
      booking({ platformFeeAmount: "4.00" }),
      booking({ id: "b2", platformFeeAmount: "4.00", attendanceStatus: "no_show" }),
      booking({ id: "b3", platformFeeAmount: "4.00", status: "refunded" }),
      booking({ id: "b4", platformFeeAmount: "4.00", testPayment: true }),
    ].map(slotBookingMoney);
    const totals = slotMoneyTotals(list);
    expect(totals).toEqual({ paid: 40, fee: 8, venueAmount: 32, addons: 0, spots: 2, bookings: 2 });
    expect(slotMoneyLine(totals)).toBe("Great price €40 · Great's fee €8 · You receive €32");
    expect(slotMoneyLine({ paid: 20, fee: 4, venueAmount: 18.5, addons: 2.5 })).toBe("Great price €20 · Great's fee €4 · You receive €18.50 (add-ons €2.50 included)");
  });

  it("puts the money on each order sheet row, by booking", () => {
    const { orders, totals } = slotOrdersWithMoney(
      [{ bookingId: "b2", person: "Ana R." }, { bookingId: "b1", person: "Joan P." }, { bookingId: "gone", person: "Guest" }],
      [booking({ platformFeeAmount: "4.00" }), booking({ id: "b2" })],
    );
    expect(orders.map((row) => row.money?.venueAmount ?? null)).toEqual([17, 16, null]);
    expect(totals).toMatchObject({ paid: 40, fee: 7, venueAmount: 33, bookings: 2 });
  });
});
