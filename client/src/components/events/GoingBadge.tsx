import { Check } from "lucide-react";

/**
 * "Going" on the card of an event the signed-in person has booked (Tim, 7 Dec):
 * Events list and cards, and Home. Whether they are going comes from
 * useMyBookings().isGoing(id).
 */
export function GoingBadge({ className = "", testId }: { className?: string; testId?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300 ${className}`}
      data-testid={testId}
    >
      <Check className="h-3 w-3" aria-hidden="true" /> Going
    </span>
  );
}
