import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bookmark, CalendarCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import {
  formatSlotDay,
  formatSlotPriceWithUnit,
  formatSlotTime,
  slotBookHref,
  slotDaySummary,
  type ListedOpenSlot,
} from "@shared/venueOpenSlots";

type SlotBookingRow = {
  id: string;
  slotId: string;
  day: string;
  startTime: string;
  endTime: string;
  people: number;
  title: string;
  venueName: string | null;
  venueSlug: string | null;
};

/** GET /api/saved-slots: a saved slot time with its slot (null start: the whole day). */
export type SavedSlotRow = {
  id: string;
  slotId: string;
  day: string;
  start: string | null;
  slot: (ListedOpenSlot & { open?: boolean }) | null;
};

/**
 * The times a person booked on venues' open slots (La Huella, 10 Dec), for
 * Plan: the slot, the venue, the day and time, with Cancel. A paid time is an
 * event booking and shows with the other bookings instead.
 *
 * Below it, Saved (Tim, 11 Dec): slot times kept for later from Swipe or a
 * venue page, with Book (the venue page opens on that slot and day) and
 * Remove. Nothing shows when there are none.
 */
export function MySlotBookings({ enabled = true }: { enabled?: boolean }) {
  const { toast } = useToast();
  const { data } = useQuery<SlotBookingRow[]>({ queryKey: ["/api/slot-bookings/mine"], enabled, retry: false });
  const { data: savedData } = useQuery<SavedSlotRow[]>({ queryKey: ["/api/saved-slots"], enabled, retry: false });
  const rows = Array.isArray(data) ? data : [];
  const saved = (Array.isArray(savedData) ? savedData : []).filter((row) => row.slot);

  const cancel = useMutation({
    mutationFn: async (id: string) => (await apiRequest("POST", `/api/slot-bookings/${id}/cancel`)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/slot-bookings/mine"] });
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
      toast({ title: "Booking cancelled", description: "Your spot is free for someone else." });
    },
    onError: (error) => toast({ title: "Could not cancel", description: readableError(error), variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `/api/saved-slots/${id}`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/saved-slots"] }),
    onError: (error) => toast({ title: "Could not remove it", description: readableError(error), variant: "destructive" }),
  });

  if (!rows.length && !saved.length) return null;
  return (
    <>
      {rows.length > 0 && (
        <section className="mt-7" data-testid="plan-slot-bookings">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-gray-500">
            <CalendarCheck className="h-4 w-4" aria-hidden="true" /> Booked times
          </h2>
          <ul className="divide-y overflow-hidden rounded-2xl border bg-white dark:bg-gray-900">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-3" data-testid={`plan-slot-booking-${row.id}`}>
                <Link href={row.venueSlug ? `/v/${row.venueSlug}` : "/venues"} className="min-w-0">
                  <span className="block text-xs font-semibold text-primary">Booked</span>
                  <span className="block truncate font-semibold text-gray-900 dark:text-white">{row.title}</span>
                  <span className="block truncate text-xs text-gray-500">
                    {[`${formatSlotDay(row.day)}, ${row.startTime} to ${row.endTime}`, row.venueName, row.people > 1 ? `${row.people} people` : null].filter(Boolean).join(" · ")}
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => cancel.mutate(row.id)}
                  disabled={cancel.isPending}
                  className="shrink-0 text-xs font-semibold text-red-600 disabled:opacity-50"
                  data-testid={`plan-slot-cancel-${row.id}`}
                >
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {saved.length > 0 && (
        <section className="mt-7" data-testid="plan-saved-slots">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-gray-500">
            <Bookmark className="h-4 w-4" aria-hidden="true" /> Saved
          </h2>
          <ul className="divide-y overflow-hidden rounded-2xl border bg-white dark:bg-gray-900">
            {saved.map((row) => {
              const slot = row.slot!;
              const open = slot.open !== false && !!slot.venueSlug;
              const when = row.start ? `${formatSlotDay(row.day)}, ${row.start}` : `${formatSlotDay(row.day)}, ${formatSlotTime(slot)}`;
              return (
                <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-3" data-testid={`plan-saved-slot-${row.id}`}>
                  <div className="min-w-0">
                    <span className="block truncate font-semibold text-gray-900 dark:text-white">{slot.title}</span>
                    <span className="block truncate text-xs text-gray-500">
                      {[when, slot.venueName, formatSlotPriceWithUnit(slot)].filter(Boolean).join(" · ")}
                    </span>
                    <span className="block truncate text-xs text-gray-500">
                      {open ? slotDaySummary(slot, row.day, row.start) : "No longer open"}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => remove.mutate(row.id)}
                      disabled={remove.isPending}
                      className="text-xs font-semibold text-gray-500 disabled:opacity-50"
                      data-testid={`plan-saved-remove-${row.id}`}
                    >
                      Remove
                    </button>
                    {open && (
                      <Link
                        href={slotBookHref(slot.venueSlug!, row.slotId, row.day)}
                        className="rounded-xl bg-gray-950 px-3 py-2 text-xs font-bold text-white dark:bg-white dark:text-gray-950"
                        data-testid={`plan-saved-book-${row.id}`}
                      >
                        Book
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
