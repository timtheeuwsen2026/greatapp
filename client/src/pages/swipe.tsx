import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { Plus, Sparkles } from "lucide-react";
import Navigation from "@/components/navigation";
import { AskBar } from "@/components/AskBar";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useCity } from "@/hooks/useCity";
import { useMyBookings } from "@/hooks/useMyBookings";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { EventDeck, deckItemHref, type DeckItem, type EventDeckHandle } from "@/components/events/EventDeck";
import { SlotDetailSheet } from "@/components/events/SlotDetailSheet";
import { useIdeaJoin, type IdeaForCard } from "@/components/events/IdeaCard";
import { slotHref } from "@/components/events/eventBits";
import { SlotBookSheet } from "@/components/profiles/SlotBookSheet";
import { firstDateOf } from "@shared/ideaDates";
import { ALL_CITIES, cityOfEvent, inCity } from "@shared/cities";
import { searchEvents, searchRank, type Searchable } from "@shared/eventSearch";
import { eventStartsAt } from "@shared/eventTime";
import { localClock, localToday, type ListedOpenSlot } from "@shared/venueOpenSlots";
import { mixDeck, slotSeries, type SlotExtras } from "@shared/slotCards";

/**
 * Swipe (Tim, 11 and 14 Dec; boards T1, T2 and SW1): the participants' first
 * tab, at /swipe. A full screen of cards to swipe (events, ideas and venues'
 * open slots in the visitor's city, soonest first) with the ask bar and a
 * microphone on top, and nothing else from the homepage.
 *
 * - Swipe right: an event is saved to Plan, an idea gets I'm in, an open
 *   slot is saved to Plan.
 * - Tap: the detail. The event or idea page; for a slot its detail sheet
 *   (board SW3b), where the person picks the day and Book opens the venue's
 *   Book a spot sheet on it.
 * - A venue slot is one card per series with its next dates (Tim, point 121),
 *   at most one card per venue per round, and the kinds of card are mixed
 *   (@shared/slotCards mixDeck).
 * - The ask bar filters the cards. Enter with nothing that matches offers
 *   "Start an idea with this": the idea builder with the words as the title.
 *   Asking in a sentence ("Plan my week", point 83) comes later.
 * - The microphone fills the ask bar by voice where the browser can.
 * - /swipe?q=words opens with the words in the ask bar: the homepage's ask
 *   bar sends people here.
 *
 * The homepage stays at "/" for everyone (Tim, 14 Dec); the logo goes there.
 */

type PublicIdea = IdeaForCard & {
  id: string;
  title: string;
  city: string | null;
  activity: string | null;
  category: string | null;
  estimatedStart: string | null;
  joinCount: number;
  joinedByMe: boolean;
  mine: boolean;
  description: string | null;
};

type SavedSlot = { id: string; slotId: string; day: string; start?: string | null };
type ListedSlot = ListedOpenSlot & SlotExtras;

/** How many coming dates of a slot series its card and detail offer (one card per series, point 121). */
const SLOT_DATES_OFFERED = 6;

export const IDEA_WITH_TITLE_HREF = (title: string) =>
  `/create-experience?start=idea&title=${encodeURIComponent(title.trim().slice(0, 120))}`;

/** The words an ask matches on, per card. */
function searchableOf(item: DeckItem): Searchable {
  if (item.kind === "event") return item.event;
  if (item.kind === "idea") {
    return {
      title: item.idea.title,
      activity: item.idea.activity,
      category: item.idea.category,
      city: item.idea.city,
      location: item.idea.place,
      hostName: item.idea.posterFirstName,
      description: item.idea.description,
    };
  }
  return {
    title: item.slot.title,
    city: item.slot.venueCity,
    location: item.slot.venueName,
    hostName: item.slot.venueName,
    description: item.slot.description,
  };
}

export default function SwipePage() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const { isAuthenticated } = useAuth();
  const { isGoing, myBookingIsTest } = useMyBookings();
  const join = useIdeaJoin();
  const deckRef = useRef<EventDeckHandle>(null);
  const askRef = useRef<HTMLInputElement>(null);
  const offerRef = useRef<HTMLButtonElement>(null);

  const { city } = useCity();
  const cityParam = city && city !== ALL_CITIES ? city : undefined;

  // The words from the homepage's ask bar (/swipe?q=...).
  const askedFor = new URLSearchParams(search).get("q")?.trim() ?? "";
  const [ask, setAsk] = useState(askedFor);
  const [asked, setAsked] = useState(!!askedFor);
  const [listening, setListening] = useState(false);
  useEffect(() => {
    if (!askedFor) return;
    setAsk(askedFor);
    setAsked(true);
  }, [askedFor]);

  const { data: experiences = [], isLoading } = useQuery<any[]>({
    queryKey: ["/api/experiences?includeParticipants=true"],
    retry: 2,
  });
  const { data: ideas = [] } = useQuery<PublicIdea[]>({
    queryKey: [`/api/ideas/open${cityParam ? `?city=${encodeURIComponent(cityParam)}` : ""}`],
    retry: false,
  });
  const { data: openSlots = [] } = useQuery<ListedSlot[]>({
    queryKey: ["/api/venue-open-slots"],
    retry: false,
    staleTime: 60 * 1000,
  });
  const { data: savedEvents = [] } = useQuery<any[]>({
    queryKey: ["/api/saved-events"],
    enabled: isAuthenticated,
  });
  // Saved slots (the slot booking work adds the list). Until then: none.
  const { data: savedSlots = [] } = useQuery<SavedSlot[]>({
    queryKey: ["/api/saved-slots"],
    enabled: isAuthenticated,
    retry: false,
  });

  const savedEventIds = useMemo(
    () => new Set((Array.isArray(savedEvents) ? savedEvents : []).map((event) => event?.id)),
    [savedEvents],
  );
  const savedSlotKeys = useMemo(
    () => new Set((Array.isArray(savedSlots) ? savedSlots : []).map((entry) => `${entry.slotId}|${entry.day}`)),
    [savedSlots],
  );

  // ── The stack ─────────────────────────────────────────────────────────
  const deck = useMemo<DeckItem[]>(() => {
    const list = Array.isArray(experiences) ? experiences : [];
    const { upcoming } = searchEvents(list.filter((event) => inCity(cityOfEvent(event), city)), "", "all");
    const ideaList = (Array.isArray(ideas) ? ideas : []).filter((idea) => inCity(idea.city, city));
    // One card per slot series, with its coming dates (point 121).
    const series = slotSeries(Array.isArray(openSlots) ? openSlots : [], localToday(), { days: SLOT_DATES_OFFERED, nowTime: localClock() })
      .filter((entry) => inCity(cityOfEvent({ city: entry.slot.venueCity }), city));
    const far = Number.MAX_SAFE_INTEGER;
    return mixDeck<{ at: number; venue?: string | null } & DeckItem>([
      ...upcoming.map((event) => ({ kind: "event" as const, id: event.id, event, going: isGoing(event.id), testBooking: myBookingIsTest(event.id), at: eventStartsAt(event)?.getTime() ?? far })),
      ...ideaList.map((idea) => {
        const first = firstDateOf(idea.dateOptions) ?? idea.estimatedStart?.slice(0, 10);
        return { kind: "idea" as const, id: idea.id, idea, at: first ? new Date(`${first}T12:00:00Z`).getTime() : far };
      }),
      ...series.map((entry) => ({
        kind: "slot" as const,
        id: `slot:${entry.key}`,
        slot: entry.slot,
        day: entry.day,
        days: entry.days,
        times: entry.times,
        venue: entry.slot.venueId,
        at: eventStartsAt({ startDate: entry.day, startTime: entry.slot.startTime, city: entry.slot.venueCity })?.getTime() ?? far,
      })),
    ]).map(({ at: _at, venue: _venue, ...item }) => item as DeckItem);
  }, [experiences, ideas, openSlots, city, isGoing, myBookingIsTest]);

  const asking = ask.trim().length > 0;
  const shown = useMemo(
    () => (asking ? deck.filter((item) => searchRank(searchableOf(item), ask, "all") > 0) : deck),
    [deck, ask, asking],
  );
  const noMatch = asking && shown.length === 0 && !isLoading;

  // A series card is saved when one of its dates is (swipe right saves the next one).
  const slotSaved = (item: Extract<DeckItem, { kind: "slot" }>) =>
    (item.days?.length ? item.days : [item.day]).some((day) => savedSlotKeys.has(`${item.slot.id}|${day}`));

  // ── Yes, per kind ─────────────────────────────────────────────────────
  const saveItem = async (item: DeckItem): Promise<boolean> => {
    if (item.kind === "idea") {
      if (item.idea.mine || item.idea.joinedByMe) return false;
      join.start(item.idea, isAuthenticated);
      return true;
    }
    if (!isAuthenticated) {
      toast({ title: "Log in to save", description: "What you save goes to your Plan once you're logged in." });
      return false;
    }
    if (item.kind === "event") {
      if (savedEventIds.has(item.event.id)) return true;
      try {
        await apiRequest("POST", `/api/saved-events/${item.event.id}`);
        queryClient.invalidateQueries({ queryKey: ["/api/saved-events"] });
        toast({ title: "Saved to Plan" });
        return true;
      } catch {
        toast({ title: "Not saved", description: "Try again.", variant: "destructive" });
        return false;
      }
    }
    if (slotSaved(item)) return true;
    try {
      const res = await apiRequest("POST", "/api/saved-slots", { slotId: item.slot.id, day: item.day });
      // Without the endpoint the site answers with its own page, not JSON: not saved.
      if (String(res?.headers?.get?.("content-type") ?? "").includes("text/html")) throw new Error("404: no saved slots yet");
      queryClient.invalidateQueries({ queryKey: ["/api/saved-slots"] });
      toast({ title: "Saved to Plan", description: "Tap the card when you want to book a time." });
      return true;
    } catch (error: any) {
      const missing = /^404\b/.test(String(error?.message ?? ""));
      toast(missing
        ? { title: "Saving open slots comes soon", description: "Tap the card to book a time now." }
        : { title: "Not saved", description: "Try again.", variant: "destructive" });
      return false;
    }
  };

  const isSaved = (item: DeckItem) =>
    item.kind === "event" ? savedEventIds.has(item.event.id)
      : item.kind === "slot" ? slotSaved(item)
        : false;

  // ── The slot detail and Book ──────────────────────────────────────────
  const [detail, setDetail] = useState<{ slot: ListedSlot; day: string; days: string[] } | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [booking, setBooking] = useState<{ slot: ListedOpenSlot; day: string } | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  const bookSlug = booking?.slot.venueSlug ?? null;
  // Book a spot needs the venue's owner (a request goes to them in a chat).
  const { data: bookVenue, isError: bookVenueFailed } = useQuery<{ id: string; name: string; createdBy: string }>({
    queryKey: [`/api/v/${bookSlug}`],
    enabled: !!bookSlug,
    retry: false,
  });

  useEffect(() => {
    if (!booking) return;
    // No venue page to read: the venue page opens its own Book a spot sheet.
    if (!bookSlug || bookVenueFailed) {
      navigate(slotHref(booking.slot, booking.day));
      setBooking(null);
      return;
    }
    if (bookVenue?.createdBy) {
      setDetailOpen(false);
      setBookOpen(true);
    }
  }, [booking, bookSlug, bookVenue, bookVenueFailed, navigate]);

  const openItem = (item: DeckItem) => {
    if (item.kind === "slot") {
      // The card's slot is the series as it is on its first date. The detail
      // gets the series as saved, so each date it offers shows its own time,
      // spots and price (122.2).
      const series = (Array.isArray(openSlots) ? openSlots : []).find((entry) => entry.id === item.slot.id) ?? item.slot;
      setDetail({ slot: series, day: item.day, days: item.days?.length ? item.days : [item.day] });
      setDetailOpen(true);
      return;
    }
    navigate(deckItemHref(item));
  };

  const submitAsk = () => {
    setAsked(true);
    if (noMatch) window.requestAnimationFrame(() => offerRef.current?.focus());
    else askRef.current?.blur();
  };

  const startIdea = () => navigate(IDEA_WITH_TITLE_HREF(ask));

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#F8F7FC] dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-6 pt-4" data-testid="swipe-page">
        <h1 className="sr-only">Swipe</h1>
        <AskBar
          ref={askRef}
          value={ask}
          onChange={(text) => {
            setAsk(text);
            setAsked(false);
          }}
          onAsk={submitAsk}
          onListeningChange={setListening}
          testId="swipe-ask"
        />
        <p className="mt-2 px-1 text-xs text-gray-500" data-testid="swipe-where">
          {listening
            ? "Listening… say what you feel like doing."
            : asking
              ? `${shown.length} ${shown.length === 1 ? "card" : "cards"} for "${ask.trim()}"`
              : `Happening ${city === ALL_CITIES ? "everywhere" : `in ${city}`}`}
        </p>

        <section className="mt-3" aria-label="Cards">
          {isLoading ? (
            <div className="h-[calc(100dvh-15rem)] min-h-[24rem] max-h-[40rem] animate-pulse rounded-[26px] bg-gray-200 dark:bg-gray-800" data-testid="swipe-loading" />
          ) : noMatch ? (
            <div className="rounded-[26px] border-2 border-dashed border-primary/40 bg-white p-6 text-center dark:bg-gray-900" data-testid="swipe-no-match">
              <Sparkles className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
              <p className="mt-3 text-lg font-extrabold text-gray-950 dark:text-white">Nothing for "{ask.trim()}" yet</p>
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                {asked ? "Start it yourself. People who like it tap I'm in." : "Press Enter or Ask, or start it yourself."}
              </p>
              <Button ref={offerRef} className="mt-4 rounded-full" onClick={startIdea} data-testid="swipe-start-idea">
                <Plus className="mr-1.5 h-4 w-4" /> Start an idea with this
              </Button>
            </div>
          ) : (
            <EventDeck
              ref={deckRef}
              items={shown}
              onSave={saveItem}
              onOpen={openItem}
              isSaved={isSaved}
              empty={(
                <div className="rounded-[26px] border border-dashed bg-white p-8 text-center dark:bg-gray-900" data-testid="swipe-empty">
                  <p className="font-semibold text-gray-900 dark:text-white">Nothing {city === ALL_CITIES ? "" : `in ${city} `}to swipe yet</p>
                  <p className="mt-1 text-sm text-gray-500">Post an idea and see who wants to join.</p>
                  <Button className="mt-4 rounded-full" onClick={() => navigate("/create-experience?start=idea")}>
                    <Plus className="mr-1.5 h-4 w-4" /> Start something
                  </Button>
                </div>
              )}
              doneAction={(
                <Button variant="outline" className="rounded-full" onClick={() => navigate("/experiences")}>
                  See the list in Events
                </Button>
              )}
            />
          )}
        </section>

        <div className="mt-4 flex items-center justify-center gap-4 text-sm">
          <Link href="/create-experience?start=idea" className="font-bold text-primary hover:underline" data-testid="swipe-start-something">
            + Start something
          </Link>
        </div>
        {/* Kept from the old homepage: a visible way to reach us (app review) and the story. */}
        <p className="mt-6 text-center text-xs text-gray-400" data-testid="swipe-footer">
          <Link href="/" className="hover:underline">About Great</Link>
          {" · "}
          <Link href="/how-it-works" className="hover:underline">How it works</Link>
          {" · "}
          <a href="mailto:hello@greatexperiences.ai" className="hover:underline">hello@greatexperiences.ai</a>
        </p>
      </main>

      <SlotDetailSheet
        slot={detail?.slot ?? null}
        day={detail?.day ?? null}
        days={detail?.days}
        open={detailOpen}
        onOpenChange={(open) => {
          setDetailOpen(open);
          // Closed before Book a spot opened: nothing to book.
          if (!open && !bookOpen) setBooking(null);
        }}
        bookPending={!!booking && !bookOpen}
        onSkip={() => {
          setDetailOpen(false);
          deckRef.current?.skip();
        }}
        onBook={(day) => {
          // The day picked in the detail (point 121); the time is picked next, in Book a spot.
          if (detail) setBooking({ slot: detail.slot, day });
        }}
      />
      {booking && bookVenue?.createdBy && (
        <SlotBookSheet
          open={bookOpen}
          onOpenChange={(open) => {
            setBookOpen(open);
            if (!open) setBooking(null);
          }}
          venue={{ id: bookVenue.id, name: bookVenue.name, createdBy: bookVenue.createdBy }}
          dates={[{ slot: booking.slot, day: booking.day }]}
          initialKey={`${booking.slot.id}|${booking.day}`}
        />
      )}
      {join.dialog}
    </div>
  );
}
