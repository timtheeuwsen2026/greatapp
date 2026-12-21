import { and, gte, inArray, lte } from "drizzle-orm";
import { db } from "./db";
import { venueOpenSlotDates } from "@shared/schema";
import type { SlotDateException } from "@shared/venueOpenSlots";

/**
 * The dates of weekly slots that differ from their series (point 122.2):
 * cancelled by the venue, or changed (time, spots or price) for that date only.
 * One row per slot and day in venue_open_slot_dates.
 *
 * This is the one server reader for them. The date helpers in
 * @shared/venueOpenSlots (slotDatesBetween, slotOnDate) apply them: pass the
 * list as `exceptions`, or attach it to the slot as `dateExceptions`
 * (withDateExceptions) before sending a slot to the app.
 */

/** A stored row as the shared helpers read it. */
export function slotDateExceptionOut(row: typeof venueOpenSlotDates.$inferSelect): SlotDateException {
  return {
    day: String(row.day).slice(0, 10),
    status: row.status,
    startTime: row.startTime ?? null,
    endTime: row.endTime ?? null,
    spots: row.spots ?? null,
    pricePerPerson: row.pricePerPerson == null ? null : Number(row.pricePerPerson),
    reason: row.reason ?? null,
  };
}

/** The exceptions of some slots, per slot id, from `fromDay` (and up to `toDay`) when given. */
export async function slotDateExceptions(
  slotIds: string[],
  fromDay?: string | null,
  toDay?: string | null,
): Promise<Map<string, SlotDateException[]>> {
  const out = new Map<string, SlotDateException[]>();
  const ids = Array.from(new Set(slotIds.filter(Boolean)));
  if (!ids.length) return out;
  const rows = await db
    .select()
    .from(venueOpenSlotDates)
    .where(and(
      inArray(venueOpenSlotDates.slotId, ids),
      fromDay ? gte(venueOpenSlotDates.day, fromDay) : undefined,
      toDay ? lte(venueOpenSlotDates.day, toDay) : undefined,
    ));
  for (const row of rows) {
    const list = out.get(row.slotId) ?? [];
    list.push(slotDateExceptionOut(row));
    out.set(row.slotId, list);
  }
  return out;
}

/** The slots with their exceptions from `fromDay` on, as the API sends them (`dateExceptions`). */
export async function withDateExceptions<T extends { id: string }>(
  slots: T[],
  fromDay?: string | null,
): Promise<Array<T & { dateExceptions: SlotDateException[] }>> {
  const exceptions = await slotDateExceptions(slots.map((slot) => slot.id), fromDay);
  return slots.map((slot) => ({ ...slot, dateExceptions: exceptions.get(slot.id) ?? [] }));
}
