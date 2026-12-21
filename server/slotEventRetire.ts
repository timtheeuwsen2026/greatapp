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

/**
 * A time the slot was taken down or its day closed on keeps its link when
 * people had booked it before (their guest list), with its event cancelled so
 * a late payment is refunded (retireEmptySlotTimes). When the time can be
 * booked again (the slot is back, the day open again), the next booking
 * opens that same event again instead of being refunded at once. An event
 * whose minimum group failed stays cancelled. True when it was opened.
 */
export async function reopenSlotEvent(
  executor: Pick<typeof db, "select" | "update">,
  experienceId: string,
): Promise<boolean> {
  const [event] = await executor
    .select({ status: experiences.status, mvgStatus: experiences.mvgStatus })
    .from(experiences)
    .where(eq(experiences.id, experienceId))
    .limit(1);
  if (event?.status !== "cancelled" || event.mvgStatus === "failed") return false;
  await executor
    .update(experiences)
    .set({ status: "approved", cancelledAt: null, cancellationReason: null, updatedAt: new Date() } as any)
    .where(eq(experiences.id, experienceId));
  return true;
}
