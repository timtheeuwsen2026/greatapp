import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  applySlotDate,
  formatSlotDay,
  formatSlotPrice,
  formatSlotTime,
  slotDateException,
  slotMinimumProgress,
  slotPaysOnline,
  slotTicketType,
  slotTimesWithSpots,
  type ListedOpenSlot,
} from "@shared/venueOpenSlots";
import {
  SOLD_OUT,
  slotCutoffLine,
  slotHouseRules,
  slotPriceView,
  slotRefundLine,
  slotTimeStartsAt,
  type SlotExtras,
} from "@shared/slotCards";
import { slotBookLine, slotCover } from "./eventBits";
import { SlotPrice } from "./SlotPrice";

/**
 * The detail of an open slot (Tim, 11 Dec; board SW3b), opened by tapping its
 * card on Swipe: the coming dates of the series to pick from (point 121), the
 * opening hours with their spots left, the price with the walk-in price
 * crossed out, the refund policy, the booking cut-off and the house rules
 * (point 122), the minimum group and the venue's optional add-ons. Book opens
 * the venue's Book a spot sheet on the picked day, where the time is picked.
 */
export function SlotDetailSheet({
  slot,
  day,
  days,
  open,
  onOpenChange,
  onBook,
  onSkip,
  bookPending = false,
}: {
  /**
   * The series as the venue saved it, with its dateExceptions: each picked
   * date shows its own time, spots and price when the venue changed it.
   */
  slot: (ListedOpenSlot & SlotExtras) | null;
  /** The date the sheet opens on. */
  day: string | null;
  /** The series' coming dates to pick from. Without: `day` only. */
  days?: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Book on the picked day. */
  onBook: (day: string) => void;
  /** Not this time: close and skip the card. */
  onSkip: () => void;
  bookPending?: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(day);
  const choices = days && days.length ? days : day ? [day] : [];
  // A new card, or the sheet opened again: start on its first date.
  useEffect(() => {
    if (open) setPicked(day);
  }, [open, day, slot?.id]);

  if (!slot || !day) return null;
  const current = picked && choices.includes(picked) ? picked : day;
  const venue = slot.venueName || "The venue";
  const cover = slotCover(slot);
  const booked = slot.booked || {};
  // The slot as it is on a date: a date moved or repriced with Edit this date
  // (122.2) has its own time, spots and price, as Book a spot and the checkout have.
  const onDate = (date: string) => applySlotDate(slot, slotDateException(slot, date));
  const dated = onDate(current);
  const timesOf = (date: string) => slotTimesWithSpots(onDate(date), date, booked);
  const times = timesOf(current);
  const progress = slotMinimumProgress(slot, slot.booked, current);
  const minimum = Math.floor(Number(slot.minPeople) || 0);
  const type = slotTicketType(dated);
  const addons = Array.isArray(slot.addons) ? slot.addons : [];
  const soldOut = (date: string) => {
    const list = timesOf(date);
    return list.length > 0 && list.every((time) => time.full);
  };
  const allFull = soldOut(current);
  const price = slotPriceView(dated);
  const rules = slotHouseRules(slot);
  const cutoff = slotCutoffLine(slot);
  // One time on the day: the free cancellation runs until a moment. Several: per time.
  const refund = slotRefundLine(slot, times.length === 1 ? slotTimeStartsAt(slot, current, times[0].start) : null);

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

          {choices.length > 1 && (
            <div>
              <p className="text-sm font-semibold text-gray-950 dark:text-white" id="slot-detail-days-label">Pick a day</p>
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-labelledby="slot-detail-days-label" data-testid="slot-detail-days">
                {choices.map((date) => {
                  const active = date === current;
                  const full = soldOut(date);
                  return (
                    <button
                      key={date}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setPicked(date)}
                      className={`rounded-xl border px-3 py-1.5 text-left text-sm ${
                        active ? "border-primary bg-primary/10 font-bold text-gray-950 dark:text-white" : "bg-white text-gray-800 dark:bg-gray-900 dark:text-gray-200"
                      }`}
                      data-testid={`slot-detail-day-${date}`}
                    >
                      {formatSlotDay(date)}
                      {full && <span className="ml-1.5 text-xs font-normal text-gray-500">{SOLD_OUT}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <dl className="divide-y rounded-2xl border bg-white text-sm dark:bg-gray-900">
            <div className="flex items-baseline justify-between gap-3 px-4 py-3">
              <dt className="text-gray-500">Day</dt>
              <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-day">
                {formatSlotDay(current)} · open {formatSlotTime(dated)}
              </dd>
            </div>

            {times.length > 0 && (
              <div className="px-4 py-3">
                <dt className="text-gray-500">{times.length > 1 ? "Pick your hour when you book" : "Time"}</dt>
                <dd className="mt-2 flex flex-wrap gap-2" data-testid="slot-detail-hours">
                  {times.map((time) => (
                    <span
                      key={time.start}
                      className={`rounded-xl border px-3 py-1.5 text-sm ${time.full ? "border-gray-200 text-gray-400" : "border-primary/30 bg-primary/5 text-gray-950 dark:text-white"}`}
                      data-testid={`slot-detail-hour-${time.start}`}
                    >
                      <span className={`font-bold ${time.full ? "line-through" : ""}`}>{times.length > 1 ? time.start : `${time.start} to ${time.end}`}</span>
                      <span className="ml-1.5 text-xs text-gray-500">{time.full ? SOLD_OUT : `${time.left} ${time.left === 1 ? "spot" : "spots"} left`}</span>
                    </span>
                  ))}
                </dd>
              </div>
            )}

            <div className="flex items-baseline justify-between gap-3 px-4 py-3">
              <dt className="text-gray-500">Price</dt>
              <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-price">
                {type === "free" ? "Free" : <SlotPrice price={price} className="justify-end" testId="slot-detail-price-tag" />}
                {type !== "free" && progress ? " · pay when the slot goes ahead" : ""}
              </dd>
            </div>

            {slotPaysOnline(dated) && (
              <div className="flex items-baseline justify-between gap-3 px-4 py-3">
                <dt className="shrink-0 text-gray-500">Cancelling</dt>
                <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-policy">{refund}</dd>
              </div>
            )}

            {cutoff && (
              <div className="flex items-baseline justify-between gap-3 px-4 py-3">
                <dt className="shrink-0 text-gray-500">Booking</dt>
                <dd className="text-right font-semibold text-gray-950 dark:text-white" data-testid="slot-detail-cutoff">{cutoff}</dd>
              </div>
            )}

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

          {rules && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-gray-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-gray-200" data-testid="slot-detail-rules">
              <p className="font-bold text-gray-950 dark:text-white">House rules of {venue}</p>
              <p className="mt-1 whitespace-pre-wrap">{rules}</p>
            </div>
          )}

          <div className="rounded-2xl bg-primary/5 p-4 text-sm text-gray-800 dark:text-gray-200" data-testid="slot-detail-how">
            <p className="font-bold text-gray-950 dark:text-white">How it works</p>
            <p className="mt-1">
              {minimum >= 2
                ? `You book an hour. ${type === "free" ? "Your spot is held." : "Nothing is charged until the minimum is reached."} It goes ahead when ${minimum} people are in. ${venue} runs the slot.${type === "free" ? "" : " If it does not go ahead, you are not charged."}`
                : `${slotBookLine(dated)} ${venue} runs the slot.`}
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
              onClick={() => onBook(current)}
              disabled={allFull || bookPending}
              className="h-[54px] flex-[2] rounded-2xl bg-primary text-[17px] font-extrabold text-white disabled:opacity-50"
              data-testid="slot-detail-book"
            >
              {allFull ? SOLD_OUT : bookPending ? "Opening…" : choices.length > 1 ? `Book ${formatSlotDay(current)}` : "Book"}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
