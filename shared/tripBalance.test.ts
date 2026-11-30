import { describe, expect, it } from "vitest";
import { balanceChargeDue, balanceReminderStage, owesBalance } from "./tripBalance";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-01T09:00:00Z");
const inDays = (days: number) => new Date(now.getTime() + days * DAY);
const owing = { status: "deposit_paid", isDepositOnly: true, balancePaid: false, balanceAmount: "400.00" };

describe("which balance reminder is due", () => {
  it("is the 14-day one inside two weeks and the 3-day one inside three days", () => {
    expect(balanceReminderStage(inDays(20), now)).toBeNull();
    expect(balanceReminderStage(inDays(14), now)).toBe(14);
    expect(balanceReminderStage(inDays(5), now)).toBe(14);
    expect(balanceReminderStage(inDays(3), now)).toBe(3);
    expect(balanceReminderStage(inDays(-1), now)).toBeNull();
  });
});

describe("who still owes a balance", () => {
  it("is a standing deposit booking with something left to pay", () => {
    expect(owesBalance(owing)).toBe(true);
    expect(owesBalance({ ...owing, balancePaid: true })).toBe(false);
    expect(owesBalance({ ...owing, cancelledAt: now })).toBe(false);
    expect(owesBalance({ ...owing, status: "refunded" })).toBe(false);
    expect(owesBalance({ ...owing, isDepositOnly: false })).toBe(false);
  });
});

describe("when the saved card is charged", () => {
  it("is on the balance due date, once, and never after the trip has started", () => {
    expect(balanceChargeDue({ ...owing, balanceDueDate: inDays(1) }, inDays(15), now)).toBe(false);
    expect(balanceChargeDue({ ...owing, balanceDueDate: inDays(-0.01) }, inDays(14), now)).toBe(true);
    expect(balanceChargeDue({ ...owing, balanceDueDate: inDays(-1), balanceChargeStatus: "failed" }, inDays(13), now)).toBe(false);
    expect(balanceChargeDue({ ...owing, balanceDueDate: inDays(-20) }, inDays(-1), now)).toBe(false);
  });
});
