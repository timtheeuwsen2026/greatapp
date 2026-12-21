import { Link } from "wouter";
import { Users } from "lucide-react";
import { slotGuestListPath } from "@shared/slotBookingNotes";
import { localToday } from "@shared/venueOpenSlots";

type SlotLike = { id: string; status?: string | null; booked?: Record<string, number> | null };

/**
 * "Guests" buttons for one date of a slot in Schedule (Tim, 122.7): one per
 * time with bookings ("Guests 18:00 · 3"). A past date always gets one, to
 * mark check-ins and no-shows after the class; Schedule only counts bookings
 * from today on. Nothing for a draft or a future date nobody booked.
 */
export function SlotGuestsLinks({ slot, day, className = "" }: { slot: SlotLike | null | undefined; day: string; className?: string }) {
  if (!slot || slot.status === "draft" || !day) return null;
  const times = Object.entries(slot.booked || {})
    .filter(([key, people]) => key.startsWith(`${day}|`) && Number(people) > 0)
    .map(([key, people]) => ({ start: key.slice(day.length + 1), people: Number(people) }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const past = day < localToday();
  if (!times.length && !past) return null;
  const links = times.length ? times : [{ start: "", people: 0 }];
  return (
    <span className={`inline-flex flex-wrap gap-1 ${className}`}>
      {links.map((time) => (
        <Link
          key={time.start || "day"}
          href={slotGuestListPath(slot.id, day, time.start || null)}
          onClick={(event) => event.stopPropagation()}
          className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#4326E6] shadow-sm ring-1 ring-[#4326E6]/20 hover:bg-[#EEEBFF]"
          data-testid={`slot-guests-${slot.id}-${day}${time.start ? `-${time.start}` : ""}`}
        >
          <Users className="h-3 w-3" />
          Guests{time.start ? ` ${time.start} · ${time.people}` : ""}
        </Link>
      ))}
    </span>
  );
}
