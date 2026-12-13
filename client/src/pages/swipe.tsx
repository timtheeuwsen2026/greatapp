import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Mic, Plus, Sparkles } from "lucide-react";
import Navigation from "@/components/navigation";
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
import { ALL_CITIES, cityOfEvent, inCity, liveCityBySlug } from "@shared/cities";
import { searchEvents, searchRank, type Searchable } from "@shared/eventSearch";
import { eventStartsAt } from "@shared/eventTime";
import { liveSlotOccurrences, localClock, localToday, type ListedOpenSlot } from "@shared/venueOpenSlots";

/**
 * Swipe (Tim, 11 Dec; boards T1, T2 and SW1): the first tab, where the app
 * opens. A full screen of cards to swipe (events, ideas and venues' open
 * slots in the visitor's city, soonest first) with the ask bar and a
 * microphone on top.
 *
 * - Swipe right: an event is saved to Plan, an idea gets I'm in, an open
 *   slot is saved to Plan.
 * - Tap: the detail. The event or idea page; for a slot its detail sheet
 *   (board SW3b), where Book opens the venue's Book a spot sheet.
 * - The ask bar filters the cards. Enter with nothing that matches offers
 *   "Start an idea with this": the idea builder with the words as the title.
 *   Asking in a sentence ("Plan my week", point 83) comes later.
 * - The microphone fills the ask bar by voice where the browser can.
 *
 * Replaces Home at "/". The cities' own addresses (/barcelona, /amsterdam,
 * linked from Instagram) open Swipe in that city. The old homepage is at
 * /welcome.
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

/** How many coming days of each open slot are cards: enough to choose, not a wall of one slot. */
const SLOT_DAYS_SHOWN = 2;

export const IDEA_WITH_TITLE_HREF = (title: string) =>
  `/create-experience?start=idea&title=${encodeURIComponent(title.trim().slice(0, 120))}`;

/** The browser's speech recognition, where there is one (Chrome, Safari, the app's web view on newer phones). */
function speechRecognitionClass(): any {
  if (typeof window === "undefined") return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

function useVoiceInput(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const recognition = useRef<any>(null);
  const supported = !!speechRecognitionClass();

  useEffect(() => () => recognition.current?.abort?.(), []);

  const toggle = () => {
    const Recognition = speechRecognitionClass();
    if (!Recognition) return;
    if (listening) {
      recognition.current?.stop?.();
      return;
    }
    const instance = new Recognition();
    instance.lang = (typeof navigator !== "undefined" && navigator.language) || "en-GB";
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    instance.onresult = (event: any) => {
      const text = Array.from(event.results ?? [])
        .map((result: any) => result?.[0]?.transcript ?? "")
        .join("")
        .trim();
      if (text) onText(text);
    };
    instance.onend = () => setListening(false);
    instance.onerror = () => setListening(false);
    recognition.current = instance;
    try {
      instance.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  return { supported, listening, toggle };
}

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
  const [path, navigate] = useLocation();
  const { toast } = useToast();
  const { isAuthenticated } = useAuth();
  const { city: savedCity, setCity } = useCity();
  const { isGoing } = useMyBookings();
  const join = useIdeaJoin();
  const deckRef = useRef<EventDeckHandle>(null);
  const askRef = useRef<HTMLInputElement>(null);
  const offerRef = useRef<HTMLButtonElement>(null);

  // /barcelona and /amsterdam open that city (66.24: the Instagram links).
  const pathCity = liveCityBySlug(path.replace(/^\//, "").split(/[/?#]/)[0]);
  useEffect(() => {
    if (pathCity && savedCity !== pathCity.name) setCity(pathCity.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathCity?.name]);
  const city = pathCity?.name ?? savedCity;
  const cityParam = city && city !== ALL_CITIES ? city : undefined;

  const [ask, setAsk] = useState("");
  const [asked, setAsked] = useState(false);
  const voice = useVoiceInput((text) => {
    setAsk(text);
    setAsked(false);
  });

  const { data: experiences = [], isLoading } = useQuery<any[]>({
    queryKey: ["/api/experiences?includeParticipants=true"],
    retry: 2,
  });
  const { data: ideas = [] } = useQuery<PublicIdea[]>({
    queryKey: [`/api/ideas/open${cityParam ? `?city=${encodeURIComponent(cityParam)}` : ""}`],
    retry: false,
  });
  const { data: openSlots = [] } = useQuery<ListedOpenSlot[]>({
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
    const slots = liveSlotOccurrences(Array.isArray(openSlots) ? openSlots : [], localToday(), { perSlot: SLOT_DAYS_SHOWN, nowTime: localClock() })
      .filter((entry) => inCity(cityOfEvent({ city: entry.slot.venueCity }), city));
    const far = Number.MAX_SAFE_INTEGER;
    return [
      ...upcoming.map((event) => ({ kind: "event" as const, id: event.id, event, going: isGoing(event.id), at: eventStartsAt(event)?.getTime() ?? far })),
      ...ideaList.map((idea) => {
        const first = firstDateOf(idea.dateOptions) ?? idea.estimatedStart?.slice(0, 10);
        return { kind: "idea" as const, id: idea.id, idea, at: first ? new Date(`${first}T12:00:00Z`).getTime() : far };
      }),
      ...slots.map((entry) => ({
        kind: "slot" as const,
        id: `slot:${entry.key}`,
        slot: entry.slot,
        day: entry.day,
        at: eventStartsAt({ startDate: entry.day, startTime: entry.slot.startTime, city: entry.slot.venueCity })?.getTime() ?? far,
      })),
    ]
      .sort((a, b) => a.at - b.at)
      .map(({ at: _at, ...item }) => item as DeckItem);
  }, [experiences, ideas, openSlots, city, isGoing]);

  const asking = ask.trim().length > 0;
  const shown = useMemo(
    () => (asking ? deck.filter((item) => searchRank(searchableOf(item), ask, "all") > 0) : deck),
    [deck, ask, asking],
  );
  const noMatch = asking && shown.length === 0 && !isLoading;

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
    if (savedSlotKeys.has(`${item.slot.id}|${item.day}`)) return true;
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
      : item.kind === "slot" ? savedSlotKeys.has(`${item.slot.id}|${item.day}`)
        : false;

  // ── The slot detail and Book ──────────────────────────────────────────
  const [detail, setDetail] = useState<{ slot: ListedOpenSlot; day: string } | null>(null);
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
      setDetail({ slot: item.slot, day: item.day });
      setDetailOpen(true);
      return;
    }
    navigate(deckItemHref(item));
  };

  const submitAsk = (event: React.FormEvent) => {
    event.preventDefault();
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
        <form role="search" onSubmit={submitAsk} data-testid="swipe-ask">
          <div className="flex items-center gap-2 rounded-[26px] border-2 border-primary bg-white py-1.5 pl-4 pr-1.5 dark:bg-gray-900">
            <input
              ref={askRef}
              type="search"
              value={ask}
              onChange={(event) => {
                setAsk(event.target.value);
                setAsked(false);
              }}
              placeholder="What do you feel like doing?"
              aria-label="What do you feel like doing?"
              enterKeyHint="search"
              className="h-10 min-w-0 flex-1 bg-transparent text-sm font-bold text-gray-950 outline-none placeholder:text-gray-500 dark:text-white [&::-webkit-search-cancel-button]:hidden"
              data-testid="swipe-ask-input"
            />
            {voice.supported && (
              <button
                type="button"
                onClick={voice.toggle}
                aria-pressed={voice.listening}
                aria-label={voice.listening ? "Stop listening" : "Say it"}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${voice.listening ? "animate-pulse bg-red-100 text-red-600" : "text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"}`}
                data-testid="swipe-ask-mic"
              >
                <Mic className="h-5 w-5" />
              </button>
            )}
            <button
              type="submit"
              className="h-10 shrink-0 rounded-full bg-primary px-4 text-sm font-extrabold text-white hover:bg-primary/90"
              data-testid="swipe-ask-submit"
            >
              Ask
            </button>
          </div>
        </form>
        <p className="mt-2 px-1 text-xs text-gray-500" data-testid="swipe-where">
          {voice.listening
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
          <Link href="/welcome" className="hover:underline">About Great</Link>
          {" · "}
          <Link href="/how-it-works" className="hover:underline">How it works</Link>
          {" · "}
          <a href="mailto:hello@greatexperiences.ai" className="hover:underline">hello@greatexperiences.ai</a>
        </p>
      </main>

      <SlotDetailSheet
        slot={detail?.slot ?? null}
        day={detail?.day ?? null}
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
        onBook={() => {
          if (detail) setBooking(detail);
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
