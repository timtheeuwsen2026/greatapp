import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { formatSlotDay } from "@shared/venueOpenSlots";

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

/**
 * The times a person booked on venues' open slots (La Huella, 10 Dec), for
 * Plan: the slot, the venue, the day and time, with Cancel. Nothing shows
 * when there are none.
 */
export function MySlotBookings({ enabled = true }: { enabled?: boolean }) {
  const { toast } = useToast();
  const { data } = useQuery<SlotBookingRow[]>({ queryKey: ["/api/slot-bookings/mine"], enabled, retry: false });
  const rows = Array.isArray(data) ? data : [];

  const cancel = useMutation({
    mutationFn: async (id: string) => (await apiRequest("POST", `/api/slot-bookings/${id}/cancel`)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/slot-bookings/mine"] });
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
      toast({ title: "Booking cancelled", description: "Your spot is free for someone else." });
    },
    onError: (error) => toast({ title: "Could not cancel", description: readableError(error), variant: "destructive" }),
  });

  if (!rows.length) return null;
  return (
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
  );
}
