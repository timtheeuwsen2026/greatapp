import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  formatSlotDay,
  formatSlotPrice,
  formatSlotPriceWithUnit,
  formatSlotTime,
  slotMinimumProgress,
  slotTicketType,
  slotTimesWithSpots,
  type ListedOpenSlot,
} from "@shared/venueOpenSlots";
import { slotBookLine, slotCover } from "./eventBits";

/**
 * The detail of an open slot (Tim, 11 Dec; board SW3b), opened by tapping its
 * card on Swipe: the day and the opening hours, the hours with their spots
 * left, the price, the minimum group, the venue's optional add-ons and how it
 * works. Book opens the venue's Book a spot sheet on this day.
 *
 * The amount shows here, never on the card.
 */
export function SlotDetailSheet({
  slot,
  day,
  open,
  onOpenChange,
  onBook,
  onSkip,
  bookPending = false,
}: {
  slot: ListedOpenSlot | null;
  day: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBook: () => void;
  /** Not this time: close and skip the card. */
  onSkip: () => void;
  bookPending?: boolean;
}) {
  if (!slot || !day) return null;
  const venue = slot.venueName || "The venue";
  const cover = slotCover(slot);
  const times = slotTimesWithSpots(slot, day, slot.booked || {});
  const progress = slotMinimumProgress(slot, slot.booked, day);
  const minimum = Math.floor(Number(slot.minPeople) || 0);
  const type = slotTicketType(slot);
  const addons = Array.isArray(slot.addons) ? slot.addons : [];
  const allFull = times.length > 0 && times.every((time) => time.full);

  const priceLine = (() => {
    const price = formatSlotPriceWithUnit(slot);
    if (type === "free") return "Free";
    if (progress) return `${price} · pay when the slot goes ahead`;
    return price;
  })();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg" data-testid="slot-detail">
        {cover ? (
          <img src={cover} alt="" className="h-44 w-full rounded-t-3xl object-cover" />
        ) : (
          <div className="h-24 w-full rounded-t-3xl bg-amber-100 dark:bg-amber-950/40" aria-hidden="true" />
        )}
        <div className="space-y-4 p-5">
          <SheetHeader className="space-y-1 text-left">
            <p className="text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">Open slot on Great · {venue}</p>
            <SheetTitle className="text-[28px] font-extrabold leading-tight">{slot.title}</SheetTitle>
            <SheetDescription className="text-sm text-gray-700 dark:text-gray-300">
              {slot.description || `At ${[venue, slot.venueCity].filter(Boolean).join(", ")}.`}
            </SheetDescription>
          </SheetHeader>

          <dl className="divide-y rounded-2xl border bg-white text-sm dark:bg-gray-900">
            <div className="flex items-baseline justify-between gap-3 px-4 py-3">
              <dt className="text-gray-500">Day</dt>
              <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-day">
                {formatSlotDay(day)} · open {formatSlotTime(slot)}
              </dd>
            </div>

            {times.length > 0 && (
              <div className="px-4 py-3">
                <dt className="text-gray-500">{times.length > 1 ? "Pick your hour when you book" : "Time"}</dt>
                <dd className="mt-2 flex flex-wrap gap-2" data-testid="slot-detail-hours">
                  {times.map((time) => (
                    <span
                      key={time.start}
                      className={`rounded-xl border px-3 py-1.5 text-sm ${time.full ? "border-gray-200 text-gray-400 line-through" : "border-primary/30 bg-primary/5 text-gray-950 dark:text-white"}`}
                      data-testid={`slot-detail-hour-${time.start}`}
                    >
                      <span className="font-bold">{times.length > 1 ? time.start : `${time.start} to ${time.end}`}</span>
                      <span className="ml-1.5 text-xs text-gray-500">{time.full ? "Full" : `${time.left} ${time.left === 1 ? "spot" : "spots"} left`}</span>
                    </span>
                  ))}
                </dd>
              </div>
            )}

            <div className="flex items-baseline justify-between gap-3 px-4 py-3">
              <dt className="text-gray-500">Price</dt>
              <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-price">{priceLine}</dd>
            </div>

            {progress && (
              <div className="flex items-baseline justify-between gap-3 px-4 py-3">
                <dt className="text-gray-500">Needs</dt>
                <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-minimum">
                  {progress.met
                    ? `Going ahead · ${progress.count} in`
                    : `${progress.minimum} people to go ahead · ${progress.count} in so far`}
                </dd>
              </div>
            )}

            {addons.length > 0 && (
              <div className="px-4 py-3">
                <dt className="text-gray-500">Optional add-ons from {venue}</dt>
                <dd className="mt-2 flex flex-wrap gap-2" data-testid="slot-detail-addons">
                  {addons.map((addon) => (
                    <span key={addon.id} className="rounded-xl bg-gray-100 px-3 py-1.5 text-sm text-gray-900 dark:bg-gray-800 dark:text-gray-100">
                      {addon.name} · {formatSlotPrice(addon.price, addon.currency ?? slot.currency)}
                    </span>
                  ))}
                </dd>
              </div>
            )}
          </dl>

          <div className="rounded-2xl bg-primary/5 p-4 text-sm text-gray-800 dark:text-gray-200" data-testid="slot-detail-how">
            <p className="font-bold text-gray-950 dark:text-white">How it works</p>
            <p className="mt-1">
              {minimum >= 2
                ? `You book an hour. ${type === "free" ? "Your spot is held." : "Nothing is charged until the minimum is reached."} It goes ahead when ${minimum} people are in. ${venue} runs the slot.${type === "free" ? "" : " If it does not go ahead, you are not charged."}`
                : `${slotBookLine(slot)} ${venue} runs the slot.`}
            </p>
          </div>

          <div className="flex gap-3 pb-2">
            <button
              type="button"
              onClick={onSkip}
              className="h-[54px] flex-1 rounded-2xl border border-gray-300 bg-white text-base font-bold text-gray-950 dark:bg-gray-900 dark:text-white"
              data-testid="slot-detail-skip"
            >
              Not this time
            </button>
            <button
              type="button"
              onClick={onBook}
              disabled={allFull || bookPending}
              className="h-[54px] flex-[2] rounded-2xl bg-primary text-[17px] font-extrabold text-white disabled:opacity-50"
              data-testid="slot-detail-book"
            >
              {allFull ? "Full" : bookPending ? "Opening…" : "Book"}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
