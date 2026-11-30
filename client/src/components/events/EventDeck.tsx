import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Bookmark, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { eventCategoryLabel } from "@shared/eventCategories";
import { coverOf, dayOf, eventHref, placeOf, priceLabel, timeOf, toneOf } from "./eventBits";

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
  | { kind: "event"; id: string; event: any };
// Later: | { kind: "suggestion"; id: string; suggestion: { title: string; why: string; href: string } }

const SWIPE_DISTANCE = 110;

function EventCardFace({ event }: { event: any }) {
  const tone = toneOf(event);
  const cover = coverOf(event);
  const label = eventCategoryLabel(event);
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border bg-white shadow-xl dark:bg-gray-900">
      {cover ? (
        <img src={cover} alt="" className="h-56 w-full object-cover" draggable={false} />
      ) : (
        <div className={`h-56 w-full ${tone.block}`} aria-hidden="true" />
      )}
      <div className="flex flex-1 flex-col p-5">
        {label && <p className={`text-sm font-semibold ${tone.text}`}>{label}</p>}
        <h3 className="mt-1 text-2xl font-extrabold leading-tight text-gray-950 dark:text-white">{event.title}</h3>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          {[dayOf(event), timeOf(event), placeOf(event)].filter(Boolean).join(" · ")}
        </p>
        {event.shortDescription && (
          <p className="mt-3 line-clamp-3 text-sm text-gray-700 dark:text-gray-300">{event.shortDescription}</p>
        )}
        <div className="mt-auto flex items-center justify-between pt-4">
          <span className="text-lg font-bold text-gray-950 dark:text-white">{priceLabel(event)}</span>
          <Link href={eventHref(event)} className="text-sm font-semibold text-primary hover:underline" data-testid={`deck-open-${event.id}`}>
            See details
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
  /** Called on a swipe right. Returns false when it could not be saved (not logged in). */
  onSave: (item: DeckItem) => Promise<boolean> | boolean;
  emptyAction?: React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [leaving, setLeaving] = useState<"left" | "right" | null>(null);
  const start = useRef<{ x: number; id: number } | null>(null);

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
      <div className="relative mx-auto h-[30rem] w-full max-w-sm select-none">
        {next && next.kind === "event" && (
          <div className="absolute inset-0 scale-95 opacity-70" aria-hidden="true">
            <EventCardFace event={next.event} />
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
            start.current = { x: event.clientX, id: event.pointerId };
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!start.current || start.current.id !== event.pointerId) return;
            setDragX(event.clientX - start.current.x);
          }}
          onPointerUp={() => {
            if (!start.current) return;
            start.current = null;
            if (dragX > SWIPE_DISTANCE) void decide("right");
            else if (dragX < -SWIPE_DISTANCE) void decide("left");
            else setDragX(0);
          }}
          onPointerCancel={() => {
            start.current = null;
            setDragX(0);
          }}
          data-testid={`deck-card-${current.id}`}
        >
          {current.kind === "event" && <EventCardFace event={current.event} />}
          {hint && (
            <span
              className={`absolute top-6 rounded-xl border-4 px-3 py-1 text-xl font-black uppercase ${
                hint === "save" ? "left-6 rotate-[-12deg] border-emerald-500 text-emerald-600" : "right-6 rotate-[12deg] border-gray-400 text-gray-500"
              }`}
              aria-hidden="true"
            >
              {hint === "save" ? "Save" : "Skip"}
            </span>
          )}
        </div>
      </div>

      <div className="mt-5 flex items-center justify-center gap-5">
        <Button
          type="button"
          variant="outline"
          className="h-14 w-14 rounded-full"
          onClick={() => void decide("left")}
          aria-label="Skip"
          data-testid="deck-skip"
        >
          <X className="h-6 w-6" />
        </Button>
        <span className="text-sm text-gray-500" aria-live="polite">{index + 1} of {items.length}</span>
        <Button
          type="button"
          className="h-14 w-14 rounded-full"
          onClick={() => void decide("right")}
          aria-label="Save to Plan"
          data-testid="deck-save"
        >
          <Bookmark className="h-6 w-6" />
        </Button>
      </div>
      <p className="mt-2 text-center text-xs text-gray-400">Swipe right to save to Plan, left to skip.</p>
    </div>
  );
}
