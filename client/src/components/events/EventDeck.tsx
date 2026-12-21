import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useLocation } from "wouter";
import { Check, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { eventCategoryLabel } from "@shared/eventCategories";
import {
  formatSlotDay,
  formatSlotTime,
  slotMinimumProgress,
  slotTimesWithSpots,
  type ListedOpenSlot,
} from "@shared/venueOpenSlots";
import {
  SERIES_DAYS_ON_CARD,
  SOLD_OUT,
  formatSeriesDays,
  houseRulesTeaser,
  slotHouseRules,
  slotPriceView,
  type SlotExtras,
  type SlotPriceView,
} from "@shared/slotCards";
import {
  TICKET_TYPE_LABEL,
  coverOf,
  dayOf,
  eventHref,
  eventTicketType,
  placeOf,
  slotCover,
  slotHref,
  slotSpotsText,
  spotsLeft,
  timeOf,
} from "./eventBits";
import { SlotPrice } from "./SlotPrice";
import { ideaWhenText, type IdeaForCard } from "./IdeaCard";
import { useSwipeCard } from "@/components/swipe/useSwipeCard";
import { CoverImage } from "@/components/CoverImage";

/**
 * The swipe stack (Tim, 11 Dec; boards SW1, SW1b and T2). One card at a time,
 * full height. Swipe right (or I'm in) says yes, left (or Not this time)
 * skips. Tap the card for the detail.
 *
 * Three kinds of card share one face:
 * - an event: its date and time, the place, "Event · On Great" and the ticket type;
 * - an open slot from a venue: one card per slot series (Tim, point 121) with
 *   its next dates and hours, the great price with the walk-in price crossed
 *   out, a line on the house rules (point 122) and "2 of 4 needed";
 * - an idea: no price at all.
 *
 * An event card says Free, Paid or Pay what you want, never the amount
 * (point 88). A venue slot shows its amount (point 122). The hours, the add-ons
 * and the refund policy are on the detail.
 *
 * What yes does is up to the page (onSave): the Swipe tab saves an event,
 * says I'm in to an idea and saves a slot.
 */
export type DeckItem =
  // `going`: the signed-in person booked it, so the card says Going (Tim, 7 Dec).
  // `testBooking`: on a test booking, which the count leaves out (Tim, 18 Dec).
  | { kind: "event"; id: string; event: any; going?: boolean; testBooking?: boolean }
  // Ideas are cards too (Tim, 30 Nov; board SW2): I'm in, no price.
  | { kind: "idea"; id: string; idea: IdeaForCard & { id: string; joinedByMe?: boolean; mine?: boolean } }
  // A venue's open slot (Tim, 7 Dec; board SW1b): one card per series (point
  // 121), `day` its next date and `days` the coming dates the detail offers.
  | { kind: "slot"; id: string; slot: ListedOpenSlot & SlotExtras; day: string; days?: string[]; times?: string[] };

/** Where a card's detail is: the event page, the idea page, or the venue page with the slot. */
export function deckItemHref(item: DeckItem): string {
  if (item.kind === "event") return eventHref(item.event);
  if (item.kind === "slot") return slotHref(item.slot, item.day);
  return `/ideas/${item.id}`;
}

/** The main button's word, per kind. `saved`: already said yes. */
export function yesWord(item: DeckItem, saved = false): string {
  if (item.kind === "idea") return item.idea.joinedByMe ? "You're in" : item.idea.mine ? "Your idea" : "I'm in";
  return saved ? "Saved" : "I'm in";
}

function Pill({ children, className = "", testId }: { children: React.ReactNode; className?: string; testId?: string }) {
  return (
    <span className={`rounded-xl px-2.5 py-1 text-xs font-extrabold text-white ${className}`} data-testid={testId}>
      {children}
    </span>
  );
}

/** What one card shows, per kind. */
type Face = {
  testId: string;
  cover: string | null;
  backdrop: string;
  when: string;
  label: string;
  title: string;
  where: string;
  origin: string;
  originTone: string;
  ticket: string | null;
  /** A venue slot's amount, with the walk-in price crossed out (point 122). */
  price?: SlotPriceView | null;
  /** A venue slot's house rules in one line. */
  rules?: string | null;
  going?: boolean;
  count: string;
  aside: string | null;
};

function eventFace(event: any, going = false, testBooking = false): Face {
  const left = spotsLeft(event);
  const taken = Number(event?.currentParticipants ?? event?.participantCount ?? 0);
  return {
    testId: "event-card",
    cover: coverOf(event),
    backdrop: "bg-gradient-to-b from-teal-700 to-teal-950",
    when: [dayOf(event), timeOf(event)].filter(Boolean).join(" · ") || "Date to be set",
    label: eventCategoryLabel(event) || "Event",
    title: event?.title || "Event",
    where: [placeOf(event), event?.city].filter(Boolean).filter((part, index, all) => all.indexOf(part) === index).join(" · "),
    origin: "Event · On Great",
    originTone: "bg-emerald-700",
    ticket: TICKET_TYPE_LABEL[eventTicketType(event)],
    going,
    count: `${taken} in${left !== null ? ` · ${left} ${left === 1 ? "spot" : "spots"}` : ""}`,
    // "0 in" next to Going reads as a mistake: say why (Tim, 18 Dec).
    aside: going && testBooking ? "Test booking, not counted" : null,
  };
}

function slotFace(slot: ListedOpenSlot & SlotExtras, day: string, days: string[] = [day], dateTimes?: string[]): Face {
  const dates = days.length ? days : [day];
  const times = slotTimesWithSpots(slot, day, slot.booked || {});
  // "2 of 4 needed" (Tim, 11 Dec). Slots without a minimum, or a list that
  // does not send one yet, say the spots as before.
  const progress = slotMinimumProgress(slot, slot.booked, day);
  const spots = Number(slot.spots) || 0;
  const firstSoldOut = times.length > 0 && times.every((time) => time.full);
  const count = firstSoldOut && dates.length > 1
    ? `${SOLD_OUT} on ${formatSlotDay(day)} · other dates open`
    : progress ? `${progress.label} · ${spots} ${spots === 1 ? "spot" : "spots"}` : slotSpotsText(slot, day);
  return {
    testId: "slot-card",
    cover: slotCover(slot),
    backdrop: "bg-gradient-to-b from-amber-600 to-amber-950",
    // The series' next dates on one card (point 121): "Thu 8, Thu 15, Thu 22 Jan · 18:00 to 19:00".
    // A date the venue moved says its own time (122.2).
    when: [dates.length > 1 ? formatSeriesDays(dates.slice(0, SERIES_DAYS_ON_CARD), dateTimes?.slice(0, SERIES_DAYS_ON_CARD)) : formatSlotDay(day), formatSlotTime(slot)]
      .filter(Boolean)
      .join(" · "),
    label: "Open slot",
    title: slot.title,
    where: [slot.venueName, slot.venueCity].filter(Boolean).join(" · "),
    origin: "Slot · On Great",
    originTone: "bg-emerald-700",
    ticket: null,
    price: slotPriceView(slot),
    rules: houseRulesTeaser(slotHouseRules(slot)),
    count,
    aside: dates.length > 1 ? "Pick your day next" : times.length > 1 ? "Pick your hour next" : null,
  };
}

function ideaFace(idea: IdeaForCard & { id: string }): Face {
  const placeName = idea.place ? idea.place.split(",")[0].trim() : null;
  const spots = idea.groupSizeMax ? Math.max(0, idea.groupSizeMax - (idea.joinCount ?? 0)) : null;
  return {
    testId: "idea-card",
    cover: idea.photoUrl || null,
    backdrop: "bg-gradient-to-b from-indigo-600 to-indigo-950",
    when: ideaWhenText(idea),
    label: "Idea",
    title: idea.title,
    where: [placeName, idea.city].filter(Boolean).filter((part, index, all) => all.indexOf(part) === index).join(" · "),
    origin: idea.posterFirstName ? `Idea · From ${idea.posterFirstName}` : "Idea",
    originTone: "bg-primary",
    // Ideas are meet-ups: no price at all (Tim, 11 Dec).
    ticket: null,
    count: `${idea.joinCount ?? 0} in${spots !== null ? ` · ${spots} ${spots === 1 ? "spot" : "spots"}` : ""}`,
    aside: null,
  };
}

function faceOf(item: DeckItem): Face {
  if (item.kind === "event") return eventFace(item.event, item.going, item.testBooking);
  if (item.kind === "slot") return slotFace(item.slot, item.day, item.days, item.times);
  return ideaFace(item.idea);
}

/** One card, as on board SW1: the picture, the when, the title, the place, the type and the count. */
export function SwipeCardFace({ item, children }: { item: DeckItem; children?: React.ReactNode }) {
  const face = faceOf(item);
  return (
    <div
      className={`relative flex h-full flex-col overflow-hidden rounded-[26px] text-white shadow-xl ${face.backdrop}`}
      data-testid={face.testId}
    >
      <CoverImage src={face.cover} className="absolute inset-0 h-full w-full object-cover" draggable={false} fallback={null} />
      <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/10 to-black/80" aria-hidden="true" />
      <div className="relative flex h-full flex-col gap-2 p-[18px]">
        <div className="flex flex-wrap gap-1.5">
          <Pill className="bg-primary" testId="card-when">{face.when}</Pill>
          <Pill className="bg-black/30">{face.label}</Pill>
        </div>
        <div className="flex-1" />
        <h3 className="line-clamp-3 text-[28px] font-extrabold leading-[1.05] sm:text-3xl">{face.title}</h3>
        {face.where && <p className="text-sm text-white/90">{face.where}</p>}
        <div className="flex flex-wrap gap-1.5">
          <Pill className={face.originTone}>{face.origin}</Pill>
          {face.ticket && <Pill className="bg-black/30" testId="card-ticket-type">{face.ticket}</Pill>}
          {face.price && (
            <SlotPrice
              price={face.price}
              className="rounded-xl bg-white px-2.5 py-1 text-xs font-extrabold text-gray-950"
              testId="card-price"
            />
          )}
          {face.going && <Pill className="bg-emerald-500" testId="card-going">Going ✓</Pill>}
        </div>
        {face.rules && (
          <p className="truncate text-sm text-white/90" data-testid="card-rules">
            <span className="font-bold">House rules:</span> {face.rules}
          </p>
        )}
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[15px] font-extrabold" data-testid="card-count">{face.count}</p>
          {face.aside && <p className="shrink-0 text-xs text-white/85">{face.aside}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

export type EventDeckHandle = {
  /** Skip the card on top, as Not this time does (the slot detail's own button). */
  skip: () => void;
};

export const EventDeck = forwardRef<EventDeckHandle, {
  items: DeckItem[];
  /** Swipe right. Returns false when nothing was saved. */
  onSave: (item: DeckItem) => Promise<boolean> | boolean;
  /** Tap: the detail. Without it the card's page opens. */
  onOpen?: (item: DeckItem) => void;
  /** Whether this card already has a yes (saved event or slot). */
  isSaved?: (item: DeckItem) => boolean;
  /** Shown instead of the stack when there are no cards at all. */
  empty?: React.ReactNode;
  /** Extra buttons when the stack is done. */
  doneAction?: React.ReactNode;
  /** The card's height. */
  heightClassName?: string;
}>(function EventDeck({
  items,
  onSave,
  onOpen,
  isSaved,
  empty,
  doneAction,
  heightClassName = "h-[calc(100dvh-15rem)] min-h-[24rem] max-h-[40rem]",
}, ref) {
  const [index, setIndex] = useState(0);
  const [, navigate] = useLocation();

  const current = items[index];
  const next = items[index + 1];

  const open = (item: DeckItem) => (onOpen ? onOpen(item) : navigate(deckItemHref(item)));

  // The drag, the buttons and the arrow keys: shared with Match.
  const swipe = useSwipeCard({
    active: !!current,
    onDecide: async (direction) => {
      if (direction === "right" && current) await onSave(current);
    },
    onDone: () => setIndex((value) => value + 1),
    onTap: () => {
      if (current) open(current);
    },
  });
  const decide = swipe.decide;

  // A new filter or city starts the stack again.
  const key = items.map((item) => item.id).join(",");
  useEffect(() => {
    setIndex(0);
    swipe.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useImperativeHandle(ref, () => ({ skip: () => void decide("left") }));

  if (!items.length && empty) return <>{empty}</>;

  if (!current) {
    return (
      <div className="rounded-3xl border border-dashed bg-white p-8 text-center dark:bg-gray-900" data-testid="deck-done">
        <p className="font-semibold text-gray-900 dark:text-white">{items.length ? "That's all for now" : "Nothing here yet"}</p>
        <p className="mt-1 text-sm text-gray-500">{items.length ? "What you said yes to is on your Plan." : "Try another city."}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {items.length > 0 && (
            <Button variant="outline" className="rounded-full" onClick={() => setIndex(0)} data-testid="deck-again">
              <RotateCcw className="mr-1.5 h-4 w-4" /> See them again
            </Button>
          )}
          {doneAction}
        </div>
      </div>
    );
  }

  const hint = swipe.hint;
  const saved = isSaved?.(current) ?? false;

  return (
    <div data-testid="event-deck">
      <div className={`relative mx-auto w-full max-w-md select-none ${heightClassName}`}>
        {next && (
          <div className="absolute inset-0 translate-y-2 scale-[0.96] opacity-60" aria-hidden="true">
            <SwipeCardFace item={next} />
          </div>
        )}
        <div
          className="absolute inset-0 cursor-pointer touch-pan-y outline-none focus-visible:ring-4 focus-visible:ring-primary/50 rounded-[26px]"
          role="button"
          tabIndex={0}
          aria-label={`${current.kind === "event" ? current.event.title : current.kind === "slot" ? current.slot.title : current.idea.title}. Open the detail.`}
          style={swipe.style}
          {...swipe.handlers}
          data-testid={`deck-card-${current.id}`}
        >
          <SwipeCardFace item={current}>
            <div className="mt-1 flex gap-2.5">
              <button
                type="button"
                onClick={() => void decide("left")}
                className="flex h-[50px] flex-1 items-center justify-center gap-1.5 rounded-full bg-white/20 text-[15px] font-bold text-white backdrop-blur-sm hover:bg-white/30"
                data-testid="deck-skip"
              >
                <X className="h-4 w-4" aria-hidden="true" /> Not this time
              </button>
              <button
                type="button"
                onClick={() => void decide("right")}
                className="flex h-[50px] flex-[1.2] items-center justify-center gap-1.5 rounded-full bg-white text-base font-extrabold text-gray-950 hover:bg-white/90"
                data-testid="deck-save"
              >
                <Check className="h-4 w-4" aria-hidden="true" /> {yesWord(current, saved)}
              </button>
            </div>
          </SwipeCardFace>
          {hint && (
            <span
              className={`absolute top-16 rounded-xl border-4 bg-white/80 px-3 py-1 text-xl font-black uppercase ${
                hint === "yes" ? "left-6 rotate-[-12deg] border-emerald-500 text-emerald-600" : "right-6 rotate-[12deg] border-gray-400 text-gray-500"
              }`}
              aria-hidden="true"
            >
              {hint === "yes" ? "I'm in" : "Skip"}
            </span>
          )}
        </div>
      </div>
      <p className="mt-2 text-center text-xs text-gray-500" aria-live="polite">{index + 1} of {items.length}</p>
    </div>
  );
});
