import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Check, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { eventCategoryLabel } from "@shared/eventCategories";
import { formatSlotDay, formatSlotPriceWithUnit, formatSlotTime, type ListedOpenSlot } from "@shared/venueOpenSlots";
import { coverOf, dayOf, eventHref, placeOf, priceLabel, priceOf, slotBookLine, slotCover, slotHref, slotSpotsText, spotsLeft, timeOf, toneOf } from "./eventBits";
import { IdeaCardFace, type IdeaForCard } from "./IdeaCard";

/**
 * Cards view of Events (Tim, 29 Nov; board U2f): one card at a time. Swipe
 * right (or tap Save) to save it to Plan, left (or Skip) to skip it. The same
 * filters and city as the list.
 *
 * Built for more than events: the deck holds "items", each with a kind and
 * its own card face (CardFace below); the swipe, buttons and counting stay as
 * they are. A new kind is one more line in DeckItem, deckItemHref, CardFace
 * and the Save wording.
 */
export type DeckItem =
  // `going`: the signed-in person booked it, so the card says Going instead of Book (Tim, 7 Dec).
  | { kind: "event"; id: string; event: any; going?: boolean }
  // Ideas are cards too (Tim, 30 Nov; board SW2): dashed, free, I'm in.
  | { kind: "idea"; id: string; idea: IdeaForCard & { id: string; joinedByMe?: boolean; mine?: boolean } }
  // A venue's open slot on one day (Tim, 7 Dec): Book opens the venue's Book a spot sheet.
  | { kind: "slot"; id: string; slot: ListedOpenSlot; day: string };
// Later: | { kind: "suggestion"; id: string; suggestion: { title: string; why: string; href: string } }

export function deckItemHref(item: DeckItem): string {
  if (item.kind === "event") return eventHref(item.event);
  if (item.kind === "slot") return slotHref(item.slot, item.day);
  return `/ideas/${item.id}`;
}

/** What swiping right (or the main button) does, per kind. */
function saveWord(item: DeckItem): string {
  if (item.kind === "idea") return item.idea.joinedByMe ? "You're in" : item.idea.mine ? "Your idea" : "I'm in";
  if (item.kind === "slot") return "Book";
  return "Save";
}

const SWIPE_DISTANCE = 110;

/** An event as a solid card with Book (board SW1): price, spots, and the way to book. */
function EventCardFace({ event, going = false }: { event: any; going?: boolean }) {
  const tone = toneOf(event);
  const cover = coverOf(event);
  const label = eventCategoryLabel(event);
  const left = spotsLeft(event);
  const taken = Number(event?.currentParticipants ?? event?.participantCount ?? 0);
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border bg-white shadow-xl dark:bg-gray-900" data-testid="event-card">
      {cover ? (
        <img src={cover} alt="" className="h-48 w-full shrink-0 object-cover" draggable={false} />
      ) : (
        <div className={`h-48 w-full shrink-0 ${tone.block}`} aria-hidden="true" />
      )}
      <div className="flex min-h-0 flex-1 flex-col p-5">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-gray-950 px-2.5 py-0.5 text-xs font-bold text-white dark:bg-white dark:text-gray-950">Event</span>
          {label && <span className={`text-xs font-semibold ${tone.text}`}>{label}</span>}
        </div>
        <h3 className="mt-2 line-clamp-2 text-2xl font-extrabold leading-tight text-gray-950 dark:text-white">{event.title}</h3>
        <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
          {[dayOf(event), timeOf(event), placeOf(event)].filter(Boolean).join(" · ")}
        </p>
        {event.shortDescription && (
          <p className="mt-2 line-clamp-2 text-sm text-gray-700 dark:text-gray-300">{event.shortDescription}</p>
        )}
        <div className="mt-auto flex items-center justify-between gap-3 pt-4">
          <span className="text-sm font-semibold text-gray-950 dark:text-white">
            {priceLabel(event)}{priceOf(event) > 0 ? " · ticket" : ""}
            <span className="font-normal text-gray-500">{` · ${taken} in`}{left !== null ? ` · ${left} spots` : ""}</span>
          </span>
          {going ? (
            <Link
              href={eventHref(event)}
              className="shrink-0 rounded-full bg-emerald-100 px-4 py-2 text-sm font-bold text-emerald-700 hover:bg-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-300"
              data-testid={`deck-going-${event.id}`}
            >
              Going ✓
            </Link>
          ) : (
            <Link
              href={eventHref(event)}
              className="shrink-0 rounded-full bg-gray-950 px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 dark:bg-white dark:text-gray-950"
              data-testid={`deck-book-${event.id}`}
            >
              {priceOf(event) > 0 ? "Book" : "Join"}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A venue's open slot on one day (Tim, 7 Dec): the venue, the time, the spots
 * and the price, with Book. The slot's own photo and line when the venue gave
 * them (Tim, 10 Dec). Book on a free slot holds a spot; on a paid one it sends
 * the venue a request, and nothing is charged until it says yes.
 */
function SlotCardFace({ slot, day }: { slot: ListedOpenSlot; day: string }) {
  const venue = slot.venueName || "The venue";
  const cover = slotCover(slot);
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border bg-white shadow-xl dark:bg-gray-900" data-testid="slot-card">
      {cover ? (
        <img src={cover} alt="" className="h-48 w-full shrink-0 object-cover" draggable={false} />
      ) : (
        <div className="h-48 w-full shrink-0 bg-amber-100 dark:bg-amber-950/40" aria-hidden="true" />
      )}
      <div className="flex min-h-0 flex-1 flex-col p-5">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-amber-500 px-2.5 py-0.5 text-xs font-bold text-white">Open slot</span>
          <span className="truncate text-xs font-semibold text-amber-700 dark:text-amber-300">{venue}</span>
        </div>
        <h3 className="mt-2 line-clamp-2 text-2xl font-extrabold leading-tight text-gray-950 dark:text-white">{slot.title}</h3>
        <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
          {[formatSlotDay(day), formatSlotTime(slot), slot.venueName].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2 line-clamp-2 text-sm text-gray-700 dark:text-gray-300">
          {slot.description || slotBookLine(slot)}
        </p>
        <div className="mt-auto flex items-center justify-between gap-3 pt-4">
          <span className="text-sm font-semibold text-gray-950 dark:text-white">
            {formatSlotPriceWithUnit(slot)}
            <span className="font-normal text-gray-500">{` · ${slotSpotsText(slot, day)}`}</span>
          </span>
          <Link
            href={slotHref(slot, day)}
            className="shrink-0 rounded-full bg-gray-950 px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 dark:bg-white dark:text-gray-950"
            data-testid={`deck-book-slot-${slot.id}-${day}`}
          >
            Book
          </Link>
        </div>
      </div>
    </div>
  );
}

function CardFace({ item }: { item: DeckItem }) {
  if (item.kind === "event") return <EventCardFace event={item.event} going={item.going} />;
  if (item.kind === "slot") return <SlotCardFace slot={item.slot} day={item.day} />;
  return <IdeaCardFace idea={item.idea} />;
}

export function EventDeck({
  items,
  onSave,
  emptyAction,
}: {
  items: DeckItem[];
  /** Swipe right: an event is saved to Plan, an idea gets I'm in. Returns false when nothing was saved. */
  onSave: (item: DeckItem) => Promise<boolean> | boolean;
  emptyAction?: React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [leaving, setLeaving] = useState<"left" | "right" | null>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const [, navigate] = useLocation();

  // A new filter or city starts the deck again.
  const key = items.map((item) => item.id).join(",");
  useEffect(() => {
    setIndex(0);
    setDragX(0);
    setLeaving(null);
  }, [key]);

  const current = items[index];
  const next = items[index + 1];

  const decide = async (direction: "left" | "right") => {
    if (!current || leaving) return;
    setLeaving(direction);
    if (direction === "right") await onSave(current);
    window.setTimeout(() => {
      setIndex((value) => value + 1);
      setDragX(0);
      setLeaving(null);
    }, 180);
  };

  // Arrow keys do the same as the swipe.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "ArrowLeft") void decide("left");
      if (event.key === "ArrowRight") void decide("right");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!current) {
    return (
      <div className="rounded-3xl border border-dashed bg-white p-8 text-center dark:bg-gray-900" data-testid="deck-done">
        <p className="font-semibold text-gray-900 dark:text-white">{items.length ? "That's all for now" : "No events here yet"}</p>
        <p className="mt-1 text-sm text-gray-500">{items.length ? "Saved events are on your Plan." : "Try another category or city."}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {items.length > 0 && (
            <Button variant="outline" className="rounded-full" onClick={() => setIndex(0)} data-testid="deck-again">
              <RotateCcw className="mr-1.5 h-4 w-4" /> See them again
            </Button>
          )}
          {emptyAction}
        </div>
      </div>
    );
  }

  const offset = leaving === "right" ? 600 : leaving === "left" ? -600 : dragX;
  const hint = offset > 40 ? "save" : offset < -40 ? "skip" : null;

  return (
    <div data-testid="event-deck">
      <div className="relative mx-auto h-[26rem] w-full max-w-sm cursor-pointer select-none sm:h-[31rem]">
        {next && (
          <div className="absolute inset-0 scale-95 opacity-70" aria-hidden="true">
            <CardFace item={next} />
          </div>
        )}
        <div
          className="absolute inset-0 touch-pan-y"
          style={{
            transform: `translateX(${offset}px) rotate(${offset / 20}deg)`,
            transition: start.current ? "none" : "transform 180ms ease-out",
          }}
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest("a,button")) return;
            start.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!start.current || start.current.id !== event.pointerId) return;
            setDragX(event.clientX - start.current.x);
          }}
          onPointerUp={(event) => {
            if (!start.current) return;
            const moved = Math.abs(event.clientX - start.current.x) + Math.abs(event.clientY - start.current.y);
            start.current = null;
            if (dragX > SWIPE_DISTANCE) void decide("right");
            else if (dragX < -SWIPE_DISTANCE) void decide("left");
            else {
              setDragX(0);
              // A tap, not a swipe: open the event or the idea (Tim, 30 Nov).
              if (moved < 8) navigate(deckItemHref(current));
            }
          }}
          onPointerCancel={() => {
            start.current = null;
            setDragX(0);
          }}
          data-testid={`deck-card-${current.id}`}
        >
          <CardFace item={current} />
          {hint && (
            <span
              className={`absolute top-6 rounded-xl border-4 px-3 py-1 text-xl font-black uppercase ${
                hint === "save" ? "left-6 rotate-[-12deg] border-emerald-500 text-emerald-600" : "right-6 rotate-[12deg] border-gray-400 text-gray-500"
              }`}
              aria-hidden="true"
            >
              {hint === "save" ? (current.kind === "event" ? "Save" : current.kind === "slot" ? "Book" : "I'm in") : "Skip"}
            </span>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="h-12 flex-1 rounded-full text-base"
          onClick={() => void decide("left")}
          data-testid="deck-skip"
        >
          <X className="mr-1.5 h-5 w-5" /> Not this time
        </Button>
        <Button
          type="button"
          className="h-12 flex-1 rounded-full text-base"
          onClick={() => void decide("right")}
          data-testid="deck-save"
        >
          <Check className="mr-1.5 h-5 w-5" /> {saveWord(current)}
        </Button>
      </div>
      <p className="mt-2 text-center text-xs text-gray-500" aria-live="polite">{index + 1} of {items.length}</p>
      <p className="mt-1 text-center text-xs text-gray-400">Tap a card for details. Swipe right: an event goes to your Plan, an idea gets your I'm in, an open slot opens Book.</p>
    </div>
  );
}
