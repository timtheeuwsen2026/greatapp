import { eq } from "drizzle-orm";
import { bookings, experiences, venueSlotEvents } from "@shared/schema";
import type { db } from "./db";

/**
 * Lets go of the hidden event of a slot time nobody holds a spot on: the
 * time left its date (122.2), or the slot was taken down or the day closed
 * (122.4). The link to the slot goes, so a later booking of the same time
 * makes a fresh event; the event itself is cancelled, so a payment from a
 * checkout that was still open is refunded when it lands (createBookingForUser),
 * and is put away when nobody ever booked it.
 */
export async function retireSlotEvent(
  executor: Pick<typeof db, "select" | "update" | "delete">,
  link: { id: string; experienceId: string },
  reason: string,
  now: Date = new Date(),
): Promise<void> {
  await executor.delete(venueSlotEvents).where(eq(venueSlotEvents.id, link.id));
  const [anyBooking] = await executor
    .select({ id: bookings.id })
    .from(bookings)
    .where(eq(bookings.experienceId, link.experienceId))
    .limit(1);
  await executor
    .update(experiences)
    .set({ status: "cancelled", cancelledAt: now, cancellationReason: reason, ...(anyBooking ? {} : { archivedAt: now }) } as any)
    .where(eq(experiences.id, link.experienceId));
}
