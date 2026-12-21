import { describe, expect, it, vi } from "vitest";

/**
 * Booked slot times in the venue's calendar feed (Tim, 122.10 B): timed at
 * the right moment (Barcelona and Amsterdam are on Central European Time),
 * one stable UID per slot, date and time so a calendar updates instead of
 * duplicating, cancelled when the venue cancels the date or nobody is left,
 * and only first name and initial, as the feed's link is its only password.
 */

vi.mock("../db", () => ({ db: {} }));
const { slotIcalEvents } = await import("../slotGuests");
const { buildIcalFeed } = await import("../ical");

const row = (overrides: Record<string, any> = {}) => ({
  slotId: "slot-1",
  slotTitle: "Strength class",
  day: "2027-01-08",
  startTime: "18:00",
  endTime: "19:00",
  experienceId: "exp-1",
  bookingId: "b-1",
  slotBookingId: null,
  userId: "ana",
  person: { firstName: "Ana", lastName: "García", email: "ana@example.test" },
  people: 2,
  status: "booked" as const,
  attendance: "unknown" as const,
  ticketName: "18:00 to 19:00",
  addons: [],
  amount: 40,
  test: false,
  bookedAt: new Date("2027-01-02T10:00:00Z"),
  changedAt: new Date("2027-01-02T10:00:00Z"),
  ...overrides,
});

const OPTIONS = { city: "Barcelona", location: "Reboot Bruc, Carrer del Bruc 1", appBaseUrl: "https://great.example" };

function feed(rows: any[], options: Record<string, any> = OPTIONS) {
  return buildIcalFeed("Reboot Bruc", slotIcalEvents(rows, options as any), new Date("2027-01-05T00:00:00Z"));
}

describe("a booked slot time in the venue's feed", () => {
  it("is timed in UTC from Barcelona time, with who is coming and the guest list", () => {
    const ics = feed([
      row(),
      row({ bookingId: "b-2", userId: "marc", person: { firstName: "Marc", lastName: "Puig", email: "marc@example.test" }, people: 1 }),
      row({ bookingId: "b-3", status: "cancelled_kept", person: { firstName: "Joan", lastName: "Vila", email: "joan@example.test" } }),
    ]);
    const lines = ics.split("\r\n");
    // 18:00 in Barcelona in January is 17:00 UTC.
    expect(lines).toContain("DTSTART:20270108T170000Z");
    expect(lines).toContain("DTEND:20270108T180000Z");
    expect(lines).toContain("UID:slot-slot-1-2027-01-08-1800@greatexperiences.ai");
    expect(lines).toContain("SUMMARY:Strength class · 3 booked");
    expect(lines).toContain("STATUS:CONFIRMED");
    expect(lines).toContain("TRANSP:TRANSPARENT");
    expect(lines).toContain("DTSTAMP:20270102T100000Z");
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain("Booked on Great.: Ana G. (2)\\, Marc P.");
    expect(unfolded).toContain("Guest list: https://great.example/venue-dashboard/slots/slot-1/guests?tab=schedule&day=2027-01-08&time=18%3A00");
    // Cancelled guests are not listed, and no email is ever in the feed.
    expect(unfolded).not.toContain("Joan");
    expect(unfolded).not.toContain("@example.test");
  });

  it("follows summer time, in Amsterdam as in Barcelona", () => {
    const ics = feed([row({ day: "2027-07-08", startTime: "09:30", endTime: "10:30" })], { ...OPTIONS, city: "Amsterdam" });
    expect(ics).toContain("DTSTART:20270708T073000Z");
    expect(ics).toContain("DTEND:20270708T083000Z");
  });

  it("keeps the same UID and stamp on every fetch, one entry per time", () => {
    const rows = [row(), row({ bookingId: "b-9", startTime: "19:00", endTime: "20:00" })];
    const first = slotIcalEvents(rows, OPTIONS);
    const again = slotIcalEvents(rows, OPTIONS);
    expect(first.map((event) => event.uid)).toEqual([
      "slot-slot-1-2027-01-08-1800@greatexperiences.ai",
      "slot-slot-1-2027-01-08-1900@greatexperiences.ai",
    ]);
    expect(again).toEqual(first);
  });

  it("is cancelled when the venue cancels the date", () => {
    const cancelledDays = new Map([["slot-1|2027-01-08", new Date("2027-01-06T09:00:00Z")]]);
    const ics = feed([row({ status: "cancelled_refunded" })], { ...OPTIONS, cancelledDays });
    expect(ics).toContain("UID:slot-slot-1-2027-01-08-1800@greatexperiences.ai");
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics).toContain("SUMMARY:Cancelled: Strength class");
    expect(ics).toContain("DTSTAMP:20270106T090000Z");
  });

  it("is cancelled when every booking of the time was cancelled", () => {
    const ics = feed([row({ status: "cancelled_kept", changedAt: new Date("2027-01-04T08:00:00Z") })]);
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics).toContain("SUMMARY:Strength class · no bookings left");
  });

  it("leaves the venue's agreed events all-day as before", () => {
    const ics = buildIcalFeed("Venue", [{
      uid: "experience-1@greatexperiences.ai",
      start: new Date("2027-01-08T12:00:00Z"),
      end: new Date("2027-01-09T12:00:00Z"),
      summary: "Retreat",
    }], new Date("2027-01-05T00:00:00Z"));
    expect(ics).toContain("DTSTART;VALUE=DATE:20270108");
    expect(ics).toContain("TRANSP:OPAQUE");
    expect(ics).toContain("STATUS:CONFIRMED");
  });
});
