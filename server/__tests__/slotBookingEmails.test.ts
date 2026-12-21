import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

/**
 * House rules and the refund policy in the participant's emails of a venue
 * slot booking (Tim, 122.5): the confirmation and the reminder, with the date
 * and time in the venue's city. Events keep their emails as they were. The
 * real notification code runs; the database, the ledger and the mail
 * provider are replaced.
 */

const mocks = vi.hoisted(() => ({ loadSlotOfEvent: vi.fn() }));

// Enough of drizzle's chain for the booking email's own sent-check and record.
const chain = (): any => {
  const step: any = {
    from: () => step,
    where: () => step,
    limit: async () => [],
    values: async () => undefined,
  };
  return step;
};
vi.mock("../db", () => ({ db: { select: () => chain(), insert: () => chain() } }));
vi.mock("../storage", () => ({
  storage: {
    getUser: async (id: string) => ({ id, firstName: "Ana", lastName: "García", email: "ana@example.test" }),
    ensureUserReferralCode: async () => "ANA1",
    promoteExperience: async () => null,
  },
}));
vi.mock("../emailPreferences", () => ({ isEmailCategoryEnabled: async () => true }));
vi.mock("../emailDeliveryLedger", () => ({
  claimImmediateEmailEvent: async () => true,
  completeEmailEvent: async () => {},
  retryOrFailEmailJob: async () => {},
  getEmailJobAttempts: async () => 1,
}));
vi.mock("../slotBookingNotes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../slotBookingNotes")>()),
  loadSlotOfEvent: mocks.loadSlotOfEvent,
}));

const originalFetch = global.fetch;
const originalResendKey = process.env.RESEND_API_KEY;

function captureSentEmail() {
  const sent: Array<{ subject: string; html: string; text: string; to: string[] }> = [];
  global.fetch = vi.fn(async (_input: any, init?: any) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
  }) as any;
  return sent;
}

const SLOT = {
  slotId: "slot-1",
  venueId: "bruc",
  day: "2027-01-08",
  startTime: "18:00",
  endTime: "19:00",
  title: "Strength class",
  venueName: "Reboot Bruc",
  city: "Barcelona",
  houseRules: "Arrive 10 minutes early.\nLate arrivals cannot join the class.",
  refundPolicy: "non_refundable",
  refundHours: null,
};

const SLOT_EVENT = {
  id: "exp-slot",
  slug: "slot-2027-01-08-1800-ab12cd34",
  title: "Strength class",
  startDate: new Date("2027-01-08T12:00:00Z"),
  endDate: new Date("2027-01-08T12:00:00Z"),
  startTime: "18:00",
  endTime: "19:00",
  city: "Barcelona",
  venue: "Reboot Bruc",
  location: "Carrer del Bruc 1",
  requireMinimumParticipants: false,
  currentParticipants: 1,
} as any;

const EVENT = { ...SLOT_EVENT, id: "exp-event", slug: "sunday-run", title: "Sunday run" };

const BOOKING = {
  id: "booking-1",
  userId: "ana",
  experienceId: "exp-slot",
  status: "confirmed",
  amount: "20.00",
  totalPrice: "20.00",
  ticketName: "18:00 to 19:00",
  ticketQuantity: 1,
  refundPolicy: "non_refundable",
  refundHours: null,
} as any;

beforeEach(() => {
  process.env.RESEND_API_KEY = "test-key";
  mocks.loadSlotOfEvent.mockReset();
  mocks.loadSlotOfEvent.mockImplementation(async (experience: any) => (experience?.id === "exp-slot" ? SLOT : null));
});

afterEach(() => {
  global.fetch = originalFetch;
  if (originalResendKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalResendKey;
});

describe("booking confirmation of a venue slot", () => {
  it("shares the venue's page with the slot and day, not the hidden event of the time", async () => {
    mocks.loadSlotOfEvent.mockResolvedValue({ ...SLOT, venueSlug: "reboot-bruc" });
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", SLOT_EVENT, { ...BOOKING, id: "booking-share" });
    expect(sent[0].text).toContain("/v/reboot-bruc?slot=slot-1&date=2027-01-08&ref=ANA1");
    expect(sent[0].text).not.toContain("/experience/slot-2027-01-08-1800-ab12cd34");
  });

  it("shares an event's own page", async () => {
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", EVENT, { ...BOOKING, id: "booking-share-event", experienceId: "exp-event" });
    expect(sent[0].text).toContain("/experience/sunday-run?ref=ANA1");
  });

  it("carries the house rules, the refund policy and the time in Barcelona", async () => {
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", SLOT_EVENT, BOOKING);

    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email.subject).toBe("You're booked: Strength class at Reboot Bruc");
    expect(email.text).toContain("Fri 8 Jan 2027, 18:00 – 19:00 (Barcelona time)");
    expect(email.text).toContain("House rules\nArrive 10 minutes early.\nLate arrivals cannot join the class.");
    expect(email.text).toContain("Cancellation policy\nNon-refundable: no refund if you cancel or don't show up.");
    expect(email.html).toContain("Arrive 10 minutes early.<br>Late arrivals cannot join the class.");
    expect(email.html).toContain("info-block");
  });

  it("gives the free-cancellation deadline the participant accepted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    onTestFinished(() => vi.useRealTimers());
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", SLOT_EVENT, { ...BOOKING, id: "booking-2", refundPolicy: "flexible", refundHours: 24 });
    expect(sent[0].text).toContain("Flexible: free cancellation until Thu 7 Jan, 18:00. After that, no refund, also if you don't show up.");
  });

  it("says there is no refund any more when booked after the free-cancellation time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-07T20:00:00Z"));
    onTestFinished(() => vi.useRealTimers());
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", SLOT_EVENT, { ...BOOKING, id: "booking-late", refundPolicy: "flexible", refundHours: 24 });
    expect(sent[0].text).toContain("Free cancellation ended Thu 7 Jan, 18:00: no refund any more if you cancel or don't show up.");
    expect(sent[0].text).not.toContain("free cancellation until");
  });

  it("leaves the rules out when neither the slot nor the venue has any", async () => {
    mocks.loadSlotOfEvent.mockResolvedValue({ ...SLOT, houseRules: null });
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", SLOT_EVENT, { ...BOOKING, id: "booking-3" });
    expect(sent[0].text).not.toContain("House rules");
    expect(sent[0].text).toContain("Cancellation policy");
  });

  it("is unchanged for an event", async () => {
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendBookingCreatedEmail("ana", EVENT, { ...BOOKING, id: "booking-4", experienceId: "exp-event" });
    expect(sent[0].subject).toBe("It's Happening! You're confirmed for Sunday run 🔥");
    expect(sent[0].text).not.toContain("House rules");
    expect(sent[0].text).not.toContain("Cancellation policy");
    expect(sent[0].html).not.toContain("info-block\"");
  });
});

describe("reminder of a venue slot", () => {
  it("repeats the house rules and the policy, with the slot's own time", async () => {
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendEvent24HourReminderEmail({
      to: "ana@example.test",
      userFirstName: "Ana",
      experienceTitle: SLOT_EVENT.title,
      experienceSlugOrId: SLOT_EVENT.slug,
      experience: SLOT_EVENT,
      booking: BOOKING,
      startTime: SLOT_EVENT.startDate,
      eventKey: "event_24h_reminder:exp-slot:booking-1",
    });
    const [email] = sent;
    expect(email.subject).toBe("Get ready! Strength class at Reboot Bruc, Fri 8 Jan, 18:00 ⏳");
    expect(email.text).toContain("is on Fri 8 Jan 2027, 18:00 – 19:00 (Barcelona time)");
    expect(email.text).toContain("House rules\nArrive 10 minutes early.");
    expect(email.text).toContain("Cancellation policy\nNon-refundable");
  });

  it("is unchanged for an event", async () => {
    const sent = captureSentEmail();
    const { notificationService } = await import("../notifications");
    await notificationService.sendEvent24HourReminderEmail({
      to: "ana@example.test",
      userFirstName: "Ana",
      experienceTitle: EVENT.title,
      experienceSlugOrId: EVENT.slug,
      experience: EVENT,
      startTime: EVENT.startDate,
      eventKey: "event_24h_reminder:exp-event:booking-4",
    });
    expect(sent[0].subject).toBe("Get ready! Sunday run starts tomorrow ⏳");
    expect(sent[0].text).not.toContain("House rules");
    expect(sent[0].text).not.toContain("Cancellation policy");
  });
});
