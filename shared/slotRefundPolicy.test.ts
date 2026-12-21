import { describe, expect, it } from "vitest";
import {
  SLOT_DATE_CANCELLED_MESSAGE,
  SLOT_POLICY_REQUIRED_MESSAGE,
  acceptedSlotPolicy,
  slotBookingPolicy,
  slotCheckoutMetadata,
  slotCheckoutRefusal,
  slotHouseRules,
  slotPolicyFromMetadata,
  slotPolicyMetadata,
  slotPolicySnapshot,
  slotPolicyText,
  slotRefundAllowed,
  slotRefundDeadline,
} from "./slotRefundPolicy";

// Tim, 122.4: a refund policy per slot, shown at checkout and accepted with a
// tick box; the booking keeps the policy it was paid under.

// Thu 24 Dec 2026, 18:00 in Barcelona (UTC+1).
const START = new Date("2026-12-24T17:00:00Z");
const FLEX = { refundPolicy: "flexible" as const, refundHours: 24 };
const FINAL = { refundPolicy: "non_refundable" as const, refundHours: null };
const found = (slot: Record<string, unknown>) => ({ slot });

describe("the policy of a slot", () => {
  it("is non-refundable unless the venue chose flexible, and keeps hours only for flexible", () => {
    expect(slotPolicySnapshot({})).toEqual(FINAL);
    expect(slotPolicySnapshot({ refundPolicy: "something else", refundHours: 12 })).toEqual(FINAL);
    expect(slotPolicySnapshot({ refundPolicy: "non_refundable", refundHours: 12 })).toEqual(FINAL);
    expect(slotPolicySnapshot({ refundPolicy: "flexible", refundHours: "24" })).toEqual(FLEX);
    expect(slotPolicySnapshot({ refundPolicy: "flexible", refundHours: null })).toEqual({ refundPolicy: "flexible", refundHours: null });
  });

  it("refunds a flexible slot up to its hours before the start, and never a non-refundable one", () => {
    expect(slotRefundDeadline(FLEX, START)?.toISOString()).toBe("2026-12-23T17:00:00.000Z");
    expect(slotRefundAllowed(FLEX, START, new Date("2026-12-23T16:59:00Z"))).toBe(true);
    expect(slotRefundAllowed(FLEX, START, new Date("2026-12-23T17:00:00Z"))).toBe(true);
    expect(slotRefundAllowed(FLEX, START, new Date("2026-12-23T17:01:00Z"))).toBe(false);
    expect(slotRefundAllowed(FINAL, START, new Date("2026-12-01T00:00:00Z"))).toBe(false);
    // Flexible with no hours set: until the start.
    expect(slotRefundDeadline({ refundPolicy: "flexible", refundHours: null }, START)?.toISOString()).toBe(START.toISOString());
  });

  it("says the policy in plain words, with the deadline in the city's time", () => {
    expect(slotPolicyText(FINAL, START)).toBe("Non-refundable: no refund if you cancel or don't show up.");
    expect(slotPolicyText(FLEX, START, "Europe/Madrid", new Date("2026-12-21T12:00:00Z"))).toBe(
      "Flexible: free cancellation until Wed 23 Dec, 18:00. After that, no refund, also if you don't show up.",
    );
    expect(slotPolicyText(FLEX, null)).toBe(
      "Flexible: free cancellation until 24 hours before the start. After that, no refund, also if you don't show up.",
    );
    expect(slotPolicyText({ refundPolicy: "flexible", refundHours: null }, null)).toBe(
      "Flexible: free cancellation until the start. After that, no refund, also if you don't show up.",
    );
  });

  it("says there is no refund any more once the free cancellation time has passed", () => {
    // Up to and at the deadline: still free.
    expect(slotPolicyText(FLEX, START, "Europe/Madrid", new Date("2026-12-23T17:00:00Z"))).toMatch(/^Flexible: free cancellation until Wed 23 Dec, 18:00\./);
    expect(slotPolicyText(FLEX, START, "Europe/Madrid", new Date("2026-12-23T17:01:00Z"))).toBe(
      "Free cancellation ended Wed 23 Dec, 18:00: no refund any more if you cancel or don't show up.",
    );
  });

  it("takes the slot's own house rules, else the venue's", () => {
    expect(slotHouseRules({ houseRules: "Arrive 10 minutes early." }, { houseRules: "Venue rules" })).toBe("Arrive 10 minutes early.");
    expect(slotHouseRules({ houseRules: "  " }, { houseRules: "Late arrivals cannot join." })).toBe("Late arrivals cannot join.");
    expect(slotHouseRules({}, {})).toBeNull();
  });
});

describe("the tick box at checkout", () => {
  it("only counts a real true", () => {
    expect(acceptedSlotPolicy({ acceptSlotPolicy: true })).toBe(true);
    expect(acceptedSlotPolicy({ acceptSlotPolicy: "true" })).toBe(false);
    expect(acceptedSlotPolicy({})).toBe(false);
    expect(acceptedSlotPolicy(null)).toBe(false);
  });

  it("refuses a slot payment without the tick, and a date the venue cancelled; never another event", () => {
    const slot = found(FLEX);
    expect(slotCheckoutRefusal(slot, { status: "approved" }, {})).toEqual({ status: 400, message: SLOT_POLICY_REQUIRED_MESSAGE, code: "slot_policy_required" });
    expect(slotCheckoutRefusal(slot, { status: "approved" }, { acceptSlotPolicy: true })).toBeNull();
    expect(slotCheckoutRefusal(slot, { status: "cancelled" }, { acceptSlotPolicy: true })).toEqual({ status: 409, message: SLOT_DATE_CANCELLED_MESSAGE, code: "slot_date_cancelled" });
    expect(slotCheckoutRefusal(null, { status: "approved" }, {})).toBeNull();
  });

  it("stamps the accepted policy on the payment and reads it back", () => {
    const at = new Date("2026-12-21T10:00:00Z");
    const metadata = slotCheckoutMetadata(found(FLEX), at);
    expect(metadata).toEqual({ slotRefundPolicy: "flexible", slotRefundHours: "24", slotPolicyAcceptedAt: "2026-12-21T10:00:00.000Z" });
    expect(slotPolicyFromMetadata(metadata)).toEqual({ ...FLEX, acceptedAt: at });
    expect(slotPolicyMetadata(FINAL, at).slotRefundHours).toBe("");
    expect(slotPolicyFromMetadata({ ticketQuantity: "1" })).toBeNull();
    expect(slotCheckoutMetadata(null)).toEqual({});
  });
});

describe("the policy written on a new booking", () => {
  const at = new Date("2026-12-21T10:00:00Z");
  const now = new Date("2026-12-21T10:05:00Z");

  it("is what the payment was stamped with, even if the slot changed since", () => {
    const stamped = slotPolicyMetadata(FLEX, at);
    const result = slotBookingPolicy(found(FINAL), { intentMetadata: stamped, accepted: false, hasPayment: true, now });
    expect(result).toEqual({ ok: true, fields: { refundPolicy: "flexible", refundHours: 24, policyAcceptedAt: at } });
  });

  it("is the slot's policy, accepted now, for a booking without a payment that ticked the box", () => {
    expect(slotBookingPolicy(found(FLEX), { accepted: true, hasPayment: false, now })).toEqual({
      ok: true, fields: { refundPolicy: "flexible", refundHours: 24, policyAcceptedAt: now },
    });
  });

  it("never refuses a booking whose payment already exists", () => {
    expect(slotBookingPolicy(found(FINAL), { intentMetadata: {}, accepted: false, hasPayment: true, now })).toEqual({
      ok: true, fields: { refundPolicy: "non_refundable", refundHours: null, policyAcceptedAt: null },
    });
  });

  it("refuses a booking with neither a payment nor the tick", () => {
    expect(slotBookingPolicy(found(FINAL), { accepted: false, hasPayment: false, now })).toMatchObject({ ok: false, status: 400, message: SLOT_POLICY_REQUIRED_MESSAGE });
  });
});
