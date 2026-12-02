import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Check, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { eventCategoryLabel } from "@shared/eventCategories";
import { coverOf, dayOf, eventHref, placeOf, priceLabel, priceOf, spotsLeft, timeOf, toneOf } from "./eventBits";
import { IdeaCardFace, type IdeaForCard } from "./IdeaCard";

/**
 * Cards view of Events (Tim, 29 Nov; board U2f): one card at a time. Swipe
 * right (or tap Save) to save it to Plan, left (or Skip) to skip it. The same
 * filters and city as the list.
 *
 * Built for more than events: the deck holds "items", each with a kind. Today
 * every item is an event; suggested activities from the system will be a
 * second kind with its own card, and the swipe, buttons and counting stay as
 * they are.
 */
export type DeckItem =
  | { kind: "event"; id: string; event: any }
  // Ideas are cards too (Tim, 30 Nov; board SW2): dashed, free, I'm in.
  | { kind: "idea"; id: string; idea: IdeaForCard & { id: string; joinedByMe?: boolean; mine?: boolean } };
// Later: | { kind: "suggestion"; id: string; suggestion: { title: string; why: string; href: string } }

export function deckItemHref(item: DeckItem): string {
  return item.kind === "event" ? eventHref(item.event) : `/ideas/${item.id}`;
}

const SWIPE_DISTANCE = 110;

/** An event as a solid card with Book (board SW1): price, spots, and the way to book. */
function EventCardFace({ event }: { event: any }) {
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
          <Link
            href={eventHref(event)}
            className="shrink-0 rounded-full bg-gray-950 px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 dark:bg-white dark:text-gray-950"
            data-testid={`deck-book-${event.id}`}
          >
            {priceOf(event) > 0 ? "Book" : "Join"}
          </Link>
        </div>
      </div>
    </div>
  );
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
            {next.kind === "event" ? <EventCardFace event={next.event} /> : <IdeaCardFace idea={next.idea} />}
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
          {current.kind === "event" ? <EventCardFace event={current.event} /> : <IdeaCardFace idea={current.idea} />}
          {hint && (
            <span
              className={`absolute top-6 rounded-xl border-4 px-3 py-1 text-xl font-black uppercase ${
                hint === "save" ? "left-6 rotate-[-12deg] border-emerald-500 text-emerald-600" : "right-6 rotate-[12deg] border-gray-400 text-gray-500"
              }`}
              aria-hidden="true"
            >
              {hint === "save" ? (current.kind === "idea" ? "I'm in" : "Save") : "Skip"}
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
          <Check className="mr-1.5 h-5 w-5" /> {current.kind === "idea" ? (current.idea.joinedByMe ? "You're in" : current.idea.mine ? "Your idea" : "I'm in") : "Save"}
        </Button>
      </div>
      <p className="mt-2 text-center text-xs text-gray-500" aria-live="polite">{index + 1} of {items.length}</p>
      <p className="mt-1 text-center text-xs text-gray-400">Tap a card for details. Swipe right: an event goes to your Plan, an idea gets your I'm in.</p>
    </div>
  );
}
