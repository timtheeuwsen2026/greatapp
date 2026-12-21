import { storage } from "./storage";
import { notificationService } from "./notifications";
import { loadSlotOfEvent, type SlotOfBookingEmail } from "./slotBookingNotes";
import type { EmailReceiptRow } from "./emailTemplates";
import { orderAddons } from "@shared/eventOrders";
import {
  cityTimeLabel,
  formatSlotWhenShort,
  guestFullName,
  slotGuestListPath,
  venueTimeZone,
} from "@shared/slotBookingNotes";
import { formatInZone } from "@shared/eventTime";
import { slotStartsAt } from "@shared/venueOpenSlots";

/**
 * The venue's email for every booking of one of its slots (Tim, 122.6).
 *
 * Until their booking system is connected, venues add these bookings to their
 * own schedule by hand, so this replaces the organiser's "Cha-ching" mail (no
 * date, no time, no contact) for slot times only. It goes to the venue
 * owner's account email and, when the venue has its own contact email that
 * differs, there too. Each recipient gets it once per booking: the delivery
 * ledger keys it by booking and recipient, so the checkout, the Stripe webhook
 * and retries cannot send it twice, and a failed send is retried by the email
 * job runner.
 *
 * Test bookings are mailed as well, marked as a test: like the venue's order
 * mails (server/venueOrderMails.ts) they hold a real spot, so the venue has to
 * know the place is taken; they are never paid out.
 */

export type SlotVenueBookingEmailInput = {
  slot: Pick<SlotOfBookingEmail, "slotId" | "day" | "startTime" | "endTime" | "title" | "venueName" | "city"> &
    Partial<Pick<SlotOfBookingEmail, "houseRules">>;
  guest: { firstName?: string | null; lastName?: string | null; email?: string | null };
  people: number;
  addons: string[];
  amount: number;
  test: boolean;
  /** A card held until a minimum group is reached, not charged yet. */
  heldForGroup: boolean;
  bookingId: string;
};

const euro = (value: number) => `€${(Number.isFinite(value) ? value : 0).toFixed(2)}`;

/** Subject, opening line, rows and button of the venue's new-booking email. */
export function buildSlotVenueBookingEmail(input: SlotVenueBookingEmailInput): {
  subject: string;
  intro: string;
  rows: EmailReceiptRow[];
  cta: { label: string; path: string };
} {
  const { slot } = input;
  const name = guestFullName(input.guest);
  const zone = venueTimeZone(slot.city);
  const dayText = formatInZone(slotStartsAt(slot.day, slot.startTime, zone), zone, { time: false });
  const zoneLabel = cityTimeLabel(slot.city);
  const time = `${slot.startTime}${slot.endTime ? ` – ${slot.endTime}` : ""}${zoneLabel ? ` (${zoneLabel})` : ""}`;
  const people = Math.max(1, Number(input.people) || 1);
  const subject = `New ${input.test ? "test " : ""}booking: ${slot.title}, ${formatSlotWhenShort(slot.day, slot.startTime, slot.city)}`;
  const intro = [
    `${name} booked ${people === 1 ? "a spot" : `${people} spots`} for ${slot.title} on ${dayText} at ${slot.startTime}. Add it to your own schedule: everything you need is below, and the guest list shows all bookings for this date.`,
    input.test ? "This is a test booking from a test account: no money was taken and it is not paid out, but the spot is held." : "",
  ].filter(Boolean).join("\n\n");
  const rows: EmailReceiptRow[] = [
    { label: "Name", value: name },
    { label: "Email", value: input.guest.email || "Not given" },
    { label: "People", value: String(people) },
    ...(input.addons.length ? [{ label: "Add-ons", value: input.addons.join(", ") }] : []),
    { label: "Date", value: dayText },
    { label: "Time", value: time },
    { label: "Slot", value: slot.title },
    // What the guest accepted at checkout: the slot's own rules, else the venue's.
    ...(slot.houseRules?.trim() ? [{ label: "House rules", value: slot.houseRules.trim() }] : []),
    {
      label: input.heldForGroup ? "Card held" : "Paid",
      value: input.test ? `${euro(input.amount)} (test, not paid out)` : euro(input.amount),
    },
    { label: "Booking", value: `#${input.bookingId.slice(0, 8).toUpperCase()}` },
  ];
  return {
    subject,
    intro,
    rows,
    cta: { label: "Open the guest list", path: slotGuestListPath(slot.slotId, slot.day, slot.startTime) },
  };
}

const HELD = new Set(["pending", "deposit_authorized"]);
const INACTIVE = new Set(["cancelled", "refunded", "failed"]);

/**
 * Sends the venue's email for this booking when it is a booking of a slot
 * time. False for any other booking, so the caller sends its usual mail.
 */
export async function sendSlotVenueBookingEmail(bookingId: string): Promise<boolean> {
  const booking = await storage.getBooking(bookingId);
  if (!booking) return false;
  const experience = await storage.getExperience(booking.experienceId);
  const slot = await loadSlotOfEvent(experience as any);
  if (!slot) return false;
  if (INACTIVE.has(String(booking.status)) || booking.cancelledAt) return true;

  const venue = await storage.getVenue(slot.venueId);
  const owner = venue?.createdBy ? await storage.getUser(venue.createdBy) : undefined;
  const guest = await storage.getUser(booking.userId);
  const email = buildSlotVenueBookingEmail({
    slot,
    guest: { firstName: guest?.firstName, lastName: guest?.lastName, email: guest?.email },
    people: Number(booking.ticketQuantity) || 1,
    addons: orderAddons(booking as any).map((addon) => `${addon.name} × ${addon.quantity}`),
    amount: Number(booking.amount) || 0,
    test: !!booking.testPayment,
    heldForGroup: HELD.has(String(booking.status)),
    bookingId: booking.id,
  });

  // The venue's bell too, so it is there when the mail is not read.
  if (owner?.id) {
    await storage.addUserNotice({
      userId: owner.id,
      noticeKey: `slot-new-booking:${booking.id}`,
      kind: "slot_new_booking",
      title: email.subject,
      body: email.rows.filter((row) => row.label !== "Booking" && row.label !== "House rules").map((row) => `${row.label}: ${row.value}`).join("\n"),
      link: email.cta.path,
      experienceId: booking.experienceId,
    }).catch((error: any) => console.error("[Slot venue mail] notice failed:", error?.message || error));
  }

  const recipients: Array<{ to: string; name?: string | null; role: string }> = [];
  if (owner?.email) recipients.push({ to: owner.email, name: owner.firstName, role: "owner" });
  const contact = String((venue as any)?.contactEmail || "").trim();
  if (contact && contact.includes("@") && !recipients.some((entry) => entry.to.toLowerCase() === contact.toLowerCase())) {
    recipients.push({ to: contact, name: (venue as any)?.contactPerson || venue?.name, role: "venue" });
  }
  if (!recipients.length) {
    console.warn(`[Slot venue mail] No email for the venue of booking ${booking.id}`);
    return true;
  }

  const failures: string[] = [];
  for (const recipient of recipients) {
    try {
      await notificationService.sendSlotVenueBookingEmail({
        to: recipient.to,
        recipientName: recipient.name,
        subject: email.subject,
        intro: email.intro,
        rows: email.rows,
        cta: email.cta,
        eventKey: `slot_venue_new_booking:${booking.id}:${recipient.role}`,
      });
    } catch (error: any) {
      failures.push(`${recipient.role}: ${error?.message || error}`);
    }
  }
  // The ledger retries a failed send; say so in the log.
  if (failures.length) throw new Error(`Venue booking email failed (${failures.join("; ")})`);
  return true;
}
