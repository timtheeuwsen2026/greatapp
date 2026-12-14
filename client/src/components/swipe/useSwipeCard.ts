import { useEffect, useRef, useState } from "react";
import type React from "react";

/**
 * The swipe of one card on top of a stack, shared by the participant deck
 * (EventDeck: Swipe and Events) and Match: drag right for yes, left to skip,
 * a tap opens the detail, the arrow keys do the same as a swipe.
 *
 * `onDecide` runs when the card is let go past the line (or a button or key
 * decides). Returning false keeps the card: it springs back instead of
 * leaving, for a yes that did not go through.
 */
export const SWIPE_DISTANCE = 110;

export type SwipeDirection = "left" | "right";

export function useSwipeCard(options: {
  /** False while there is no card: nothing to decide. */
  active: boolean;
  onDecide: (direction: SwipeDirection) => Promise<unknown> | unknown;
  /** After the card has flown out: show the next one. */
  onDone: (direction: SwipeDirection) => void;
  onTap: () => void;
}) {
  const [dragX, setDragX] = useState(0);
  const [leaving, setLeaving] = useState<SwipeDirection | null>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  const reset = () => {
    start.current = null;
    setDragX(0);
    setLeaving(null);
  };

  const decide = async (direction: SwipeDirection) => {
    if (!options.active || leaving) return;
    setLeaving(direction);
    const result = await options.onDecide(direction);
    if (result === false) {
      reset();
      return;
    }
    window.setTimeout(() => {
      options.onDone(direction);
      setDragX(0);
      setLeaving(null);
    }, 180);
  };

  // Arrow keys do the same as the swipe.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
      if (document.querySelector("[role='dialog']")) return;
      if (event.key === "ArrowLeft") void decide("left");
      if (event.key === "ArrowRight") void decide("right");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const offset = leaving === "right" ? 600 : leaving === "left" ? -600 : dragX;
  const hint: "yes" | "skip" | null = offset > 40 ? "yes" : offset < -40 ? "skip" : null;

  const handlers = {
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.target === event.currentTarget && event.key === "Enter") options.onTap();
    },
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if ((event.target as HTMLElement).closest("a,button")) return;
      start.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (!start.current || start.current.id !== event.pointerId) return;
      setDragX(event.clientX - start.current.x);
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      if (!start.current) return;
      const moved = Math.abs(event.clientX - start.current.x) + Math.abs(event.clientY - start.current.y);
      start.current = null;
      if (dragX > SWIPE_DISTANCE) void decide("right");
      else if (dragX < -SWIPE_DISTANCE) void decide("left");
      else {
        setDragX(0);
        // A tap, not a swipe: the detail.
        if (moved < 8) options.onTap();
      }
    },
    onPointerCancel: () => {
      start.current = null;
      setDragX(0);
    },
  };

  const style: React.CSSProperties = {
    transform: `translateX(${offset}px) rotate(${offset / 20}deg)`,
    transition: start.current ? "none" : "transform 180ms ease-out",
  };

  return { offset, hint, leaving, decide, reset, handlers, style };
}
