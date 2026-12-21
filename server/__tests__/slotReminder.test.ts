import { describe, expect, it, vi } from "vitest";

/**
 * The day-before reminder reaches the people booked on a venue slot time
 * (Tim, 122.5). A slot time is paid in full at checkout, so its bookings are
 * "fully_paid", which the confirmed-only list of events left out: nobody was
 * reminded and nobody saw the house rules again. Events keep their list.
 */

const sent = vi.hoisted(() => [] as any[]);

const SLOT_EVENT = { id: "exp-slot", slug: "slot-2027-01-08-1800-ab12cd34", title: "Strength class", startDate: new Date("2027-01-08T12:00:00Z") };
const EVENT = { id: "exp-event", slug: "sunday-run", title: "Sunday run", startDate: new Date("2027-01-08T12:00:00Z") };

vi.mock("../db", () => {
  const step: any = { from: () => step, where: async () => [SLOT_EVENT, EVENT] };
  return { db: { select: () => step } };
});
vi.mock("../storage", () => ({
  storage: {
    getBookingsByExperience: async (id: string) => (id === "exp-slot"
      ? [
        { id: "paid", userId: "ana", status: "fully_paid", cancelledAt: null },
        { id: "kept", userId: "marc", status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: true },
        { id: "held", userId: "joan", status: "pending", cancelledAt: null },
      ]
      : []),
    getConfirmedBookings: async (id: string) => (id === "exp-event" ? [{ id: "event-booking", userId: "ana", status: "confirmed" }] : []),
    getUser: async (id: string) => ({ id, firstName: id, email: `${id}@example.test` }),
  },
}));
vi.mock("../notifications", () => ({
  notificationService: {
    sendEvent24HourReminderEmail: async (opts: any) => {
      sent.push(opts);
      return { success: true };
    },
  },
}));

const { sendDueEvent24HourReminders } = await import("../event-reminder-scheduler");

describe("the day-before reminder", () => {
  it("goes to every paid booking of a slot time, with the booking, and to an event's confirmed list", async () => {
    const result = await sendDueEvent24HourReminders(new Date("2027-01-07T13:00:00Z"));
    expect(result).toEqual({ sent: 2, skipped: 0, errors: 0 });
    expect(sent.map((opts) => opts.eventKey)).toEqual([
      "event_24h_reminder:exp-slot:paid",
      "event_24h_reminder:exp-event:event-booking",
    ]);
    // The booking travels along, so the email shows the policy it was sold under.
    expect(sent[0].booking).toMatchObject({ id: "paid", status: "fully_paid" });
  });
});
