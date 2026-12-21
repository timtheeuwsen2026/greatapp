import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The venue's email for every slot booking (Tim, 122.6): the participant's
 * full name and email, people, add-ons, date, time, slot, amount and a button
 * to the guest list. Sent once per booking and recipient through the delivery
 * ledger, so the checkout, the Stripe webhook and retries never send it twice.
 * Replaces the organiser's "Cha-ching" mail for slot times only.
 */

const state = vi.hoisted(() => ({
  ledger: new Set<string>(),
  loadSlotOfEvent: vi.fn(),
  addUserNotice: vi.fn(async () => {}),
  venue: { id: "bruc", name: "Reboot Bruc", createdBy: "rosa", contactEmail: "hola@rebootbruc.test", contactPerson: "Front desk" } as any,
}));

const chain = (): any => {
  const step: any = { from: () => step, where: () => step, limit: async () => [], values: async () => undefined };
  return step;
};
vi.mock("../db", () => ({ db: { select: () => chain(), insert: () => chain() } }));

const USERS: Record<string, any> = {
  rosa: { id: "rosa", firstName: "Rosa", lastName: "Puig", email: "rosa@example.test" },
  ana: { id: "ana", firstName: "Ana", lastName: "García", email: "ana@example.test" },
};
const SLOT_EVENT = {
  id: "exp-slot", slug: "slot-2027-01-08-1800-ab12cd34", title: "Strength class", creatorId: "rosa",
  startDate: new Date("2027-01-08T12:00:00Z"), endDate: new Date("2027-01-08T12:00:00Z"), startTime: "18:00", endTime: "19:00",
  city: "Barcelona", venue: "Reboot Bruc", requireMinimumParticipants: false,
} as any;
const EVENT = { ...SLOT_EVENT, id: "exp-event", slug: "sunday-run", title: "Sunday run" };
const BOOKINGS: Record<string, any> = {
  "booking-1": {
    id: "booking-1", userId: "ana", experienceId: "exp-slot", status: "confirmed", amount: "41.00", totalPrice: "41.00",
    ticketName: "18:00 to 19:00", ticketQuantity: 2, testPayment: false,
    addonItems: [{ id: "shake", name: "Protein shake", unitPrice: 3, quantity: 1, total: 3, venueAmount: 3 }],
  },
  "booking-event": { id: "booking-event", userId: "ana", experienceId: "exp-event", status: "confirmed", amount: "10.00", totalPrice: "10.00", ticketQuantity: 1 },
};

vi.mock("../storage", () => ({
  storage: {
    getBooking: async (id: string) => BOOKINGS[id],
    getExperience: async (id: string) => (id === "exp-slot" ? SLOT_EVENT : EVENT),
    getBookingsByExperience: async () => [],
    getVenue: async () => state.venue,
    getUser: async (id: string) => USERS[id],
    addUserNotice: state.addUserNotice,
    ensureUserReferralCode: async () => "ANA1",
    promoteExperience: async () => null,
    syncMilestoneFulfillmentForBooking: async () => undefined,
  },
}));
vi.mock("../emailPreferences", () => ({ isEmailCategoryEnabled: async () => true }));
vi.mock("../emailDeliveryLedger", () => ({
  // A claimed key is never claimed again: the ledger's unique event key.
  claimImmediateEmailEvent: async ({ eventKey }: { eventKey: string }) => {
    if (state.ledger.has(eventKey)) return false;
    state.ledger.add(eventKey);
    return true;
  },
  completeEmailEvent: async () => {},
  retryOrFailEmailJob: async () => {},
  getEmailJobAttempts: async () => 1,
}));
vi.mock("../slotBookingNotes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../slotBookingNotes")>()),
  loadSlotOfEvent: state.loadSlotOfEvent,
}));

const SLOT = {
  slotId: "slot-1", venueId: "bruc", day: "2027-01-08", startTime: "18:00", endTime: "19:00",
  title: "Strength class", venueName: "Reboot Bruc", city: "Barcelona",
  houseRules: "Arrive 10 minutes early.", refundPolicy: "non_refundable", refundHours: null,
};

const originalFetch = global.fetch;
const originalResendKey = process.env.RESEND_API_KEY;
let sent: Array<{ subject: string; html: string; text: string; to: string[] }> = [];

beforeEach(() => {
  process.env.RESEND_API_KEY = "test-key";
  state.ledger.clear();
  state.addUserNotice.mockClear();
  state.venue = { id: "bruc", name: "Reboot Bruc", createdBy: "rosa", contactEmail: "hola@rebootbruc.test", contactPerson: "Front desk" };
  state.loadSlotOfEvent.mockReset();
  state.loadSlotOfEvent.mockImplementation(async (experience: any) => (experience?.id === "exp-slot" ? SLOT : null));
  sent = [];
  global.fetch = vi.fn(async (_input: any, init?: any) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
  }) as any;
});

afterEach(() => {
  global.fetch = originalFetch;
  if (originalResendKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalResendKey;
});

describe("the venue's new-booking email", () => {
  it("names the guest in full with email, people, add-ons, date, time, slot and amount", async () => {
    const { buildSlotVenueBookingEmail } = await import("../slotVenueMails");
    const email = buildSlotVenueBookingEmail({
      slot: SLOT,
      guest: USERS.ana,
      people: 2,
      addons: ["Protein shake × 1"],
      amount: 41,
      test: false,
      heldForGroup: false,
      bookingId: "3f2a9c1b-0000-4000-8000-000000000001",
    });
    expect(email.subject).toBe("New booking: Strength class, Fri 8 Jan, 18:00");
    expect(email.rows).toEqual([
      { label: "Name", value: "Ana García" },
      { label: "Email", value: "ana@example.test" },
      { label: "People", value: "2" },
      { label: "Add-ons", value: "Protein shake × 1" },
      { label: "Date", value: "Fri 8 Jan 2027" },
      { label: "Time", value: "18:00 – 19:00 (Barcelona time)" },
      { label: "Slot", value: "Strength class" },
      { label: "House rules", value: "Arrive 10 minutes early." },
      { label: "Paid", value: "€41.00" },
      { label: "Booking", value: "#3F2A9C1B" },
    ]);
    expect(email.cta).toEqual({
      label: "Open the guest list",
      path: "/venue-dashboard/slots/slot-1/guests?tab=schedule&day=2027-01-08&time=18%3A00",
    });
  });

  it("has no house rules row when neither the slot nor the venue has any", async () => {
    const { buildSlotVenueBookingEmail } = await import("../slotVenueMails");
    const email = buildSlotVenueBookingEmail({
      slot: { ...SLOT, houseRules: null }, guest: USERS.ana, people: 1, addons: [], amount: 20, test: false, heldForGroup: false, bookingId: "b",
    });
    expect(email.rows.map((row) => row.label)).not.toContain("House rules");
  });

  it("says when it is a test booking", async () => {
    const { buildSlotVenueBookingEmail } = await import("../slotVenueMails");
    const email = buildSlotVenueBookingEmail({
      slot: SLOT, guest: USERS.ana, people: 1, addons: [], amount: 20, test: true, heldForGroup: false, bookingId: "b",
    });
    expect(email.subject).toBe("New test booking: Strength class, Fri 8 Jan, 18:00");
    expect(email.intro).toContain("This is a test booking");
    expect(email.rows.find((row) => row.label === "Paid")?.value).toBe("€20.00 (test, not paid out)");
  });

  it("goes to the venue owner and the venue's own contact email, once per booking", async () => {
    const { sendSlotVenueBookingEmail } = await import("../slotVenueMails");
    expect(await sendSlotVenueBookingEmail("booking-1")).toBe(true);
    expect(sent.map((email) => email.to[0]).sort()).toEqual(["hola@rebootbruc.test", "rosa@example.test"]);
    expect(sent[0].subject).toBe("New booking: Strength class, Fri 8 Jan, 18:00");
    expect(sent[0].text).toContain("Ana García");
    expect(sent[0].text).toContain("Email: ana@example.test");
    expect(sent[0].text).toContain("Add-ons: Protein shake × 1");
    expect(sent[0].text).toContain("House rules: Arrive 10 minutes early.");
    expect(sent[0].text).toContain("/venue-dashboard/slots/slot-1/guests?tab=schedule&day=2027-01-08&time=18%3A00");
    expect(state.addUserNotice).toHaveBeenCalledTimes(1);

    // The checkout and the Stripe webhook both report the same booking.
    expect(await sendSlotVenueBookingEmail("booking-1")).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("is sent once when the venue's contact email is the owner's", async () => {
    state.venue = { ...state.venue, contactEmail: "ROSA@example.test" };
    const { sendSlotVenueBookingEmail } = await import("../slotVenueMails");
    await sendSlotVenueBookingEmail("booking-1");
    expect(sent.map((email) => email.to[0])).toEqual(["rosa@example.test"]);
  });

  it("is not sent for an event: the caller sends its usual mail", async () => {
    const { sendSlotVenueBookingEmail } = await import("../slotVenueMails");
    expect(await sendSlotVenueBookingEmail("booking-event")).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe("after a paid booking", () => {
  it("a slot time sends the venue email instead of Cha-ching", async () => {
    const { sendBookingNotificationsAfterPayment } = await import("../bookingEmailOrchestrator");
    await sendBookingNotificationsAfterPayment("booking-1", { sendParticipant: false });
    const subjects = sent.map((email) => email.subject);
    expect(subjects).toContain("New booking: Strength class, Fri 8 Jan, 18:00");
    expect(subjects.some((subject) => subject.startsWith("Cha-ching"))).toBe(false);
  });

  it("an event still sends Cha-ching to the organiser", async () => {
    const { sendBookingNotificationsAfterPayment } = await import("../bookingEmailOrchestrator");
    await sendBookingNotificationsAfterPayment("booking-event", { sendParticipant: false });
    expect(sent.map((email) => email.subject)).toEqual(["Cha-ching! New booking for Sunday run 🎉"]);
  });
});
