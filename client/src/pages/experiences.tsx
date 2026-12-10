import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ArrowLeft, Plus, Search } from "lucide-react";
import Navigation from "@/components/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useCity } from "@/hooks/useCity";
import { useMyBookings } from "@/hooks/useMyBookings";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { EventDeck, deckItemHref, type DeckItem } from "@/components/events/EventDeck";
import { ideaWhenText, useIdeaJoin, type IdeaForCard } from "@/components/events/IdeaCard";
import { firstDateOf } from "@shared/ideaDates";
import { EventRow, SlotRow, dayOf, eventHref, placeOf, priceLabel, priceOf, spotsLeft, toneOf } from "@/components/events/eventBits";
import { liveSlotOccurrences, localClock, localToday, type ListedOpenSlot, type SlotOccurrence } from "@shared/venueOpenSlots";
import { ALL_CITIES, LIVE_CITIES, cityOfEvent, inCity, liveCityByName } from "@shared/cities";
import { searchEvents } from "@shared/eventSearch";
import { eventStartsAt } from "@shared/eventTime";
import {
  EVENT_CATEGORIES,
  activitiesOf,
  activityById,
  currentCategory,
  eventCategoryLabel,
  eventMatchesActivity,
} from "@shared/eventCategories";

/**
 * Events (/experiences), board U2f (Tim, 29 Nov).
 *
 * - "Happening in <city>" with a Cards | List switch. List is the default.
 * - The category groups as chips, then the events by day.
 * - Ideas looking for people, with "I'm in".
 * - Other cities, and Start your own.
 * - Typing a search turns the page into search results (board U2f, search):
 *   All | Events | Ideas | Communities, with the quick filters.
 *
 * Cards shows the same events, one at a time (swipe right saves to Plan). It
 * is built to take suggested activities later: see EventDeck.
 *
 * Venues' open slots that are Live show here too (Tim, 7 Dec), each coming day
 * among the events of that day and as a card with Book. A slot says what the
 * venue opens ("Day pass"), not an activity, so it shows under All only.
 * Events you booked say Going.
 */

type View = "list" | "cards";
type ResultTab = "all" | "events" | "ideas" | "communities";
type QuickFilter = "weekend" | "near" | "free" | "open";

type PublicIdea = IdeaForCard & {
  id: string;
  title: string;
  city: string | null;
  activity: string | null;
  category: string | null;
  estimatedStart: string | null;
  groupSizeMax: number | null;
  posterFirstName: string | null;
  joinCount: number;
  joinedByMe: boolean;
  mine: boolean;
  description: string | null;
  myPicks?: string[];
};

type Community = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  isPrivate?: boolean | null;
  memberCount?: number | null;
};

const QUICK_FILTERS: Array<{ id: QuickFilter; label: string }> = [
  { id: "weekend", label: "This weekend" },
  { id: "near", label: "Near me" },
  { id: "free", label: "Free" },
  { id: "open", label: "Anyone can join" },
];

/** A ?city= link naming a live city (or "all") switches the site's city. */
function siteCityFromParam(value: string | null): string | null {
  if (!value) return null;
  if (value === ALL_CITIES) return ALL_CITIES;
  return liveCityByName(value)?.name ?? null;
}

/** The coming Saturday and Sunday (today, when it is the weekend), as local days. */
function weekendRange(now = new Date()): [Date, Date] {
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (day !== 0 && day !== 6) start.setDate(start.getDate() + (6 - day));
  if (day === 0) start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(start.getDate() + 2);
  return [start, end];
}

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (value: number) => (value * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

const NEAR_KM = 5;

/** How many coming days of each open slot Events shows. */
const SLOT_DAYS_SHOWN = 4;

/** A slot's day as an event's time fields, so it sorts, groups and filters like one. */
function slotWhen(entry: SlotOccurrence<ListedOpenSlot>) {
  return { startDate: entry.day, startTime: entry.slot.startTime, city: entry.slot.venueCity };
}

type ListEntry =
  | { kind: "event"; key: string; at: number; day: string; event: any }
  | { kind: "slot"; key: string; at: number; day: string; entry: SlotOccurrence<ListedOpenSlot> };

function ideaWhen(idea: PublicIdea): string {
  if (idea.dateOptions?.length) return ideaWhenText(idea);
  if (!idea.estimatedStart) return "Date to be agreed";
  return new Date(idea.estimatedStart).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

/** When an idea sorts among events: its first date, else far away. */
function ideaSortTime(idea: PublicIdea): number {
  const first = firstDateOf(idea.dateOptions) ?? idea.estimatedStart?.slice(0, 10);
  return first ? new Date(`${first}T12:00:00Z`).getTime() : Number.MAX_SAFE_INTEGER;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("") || "?";
}

export default function Experiences() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { isAuthenticated } = useAuth();
  const { city: siteCity, setCity: setSiteCity } = useCity();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);

  const [view, setView] = useState<View>(() => (params.get("view") === "cards" ? "cards" : "list"));
  const [searchQuery, setSearchQuery] = useState(() => params.get("search") || "");
  const [searchOpen, setSearchOpen] = useState(() => !!params.get("search"));
  const [group, setGroup] = useState<string>(() => currentCategory(params.get("category")) ?? "all");
  const [activity, setActivity] = useState(() => {
    const value = params.get("activity");
    return value && activityById(value) ? value : "";
  });
  const [tab, setTab] = useState<ResultTab>("all");
  const [filters, setFilters] = useState<Set<QuickFilter>>(new Set());
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  const focusIdea = params.get("idea");

  // A ?city= link switches the site's city, as before.
  useEffect(() => {
    const live = siteCityFromParam(params.get("city"));
    if (live) setSiteCity(live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The page's state stays in the address, so Back and shared links work.
  useEffect(() => {
    const next = new URLSearchParams(window.location.search);
    view === "cards" ? next.set("view", "cards") : next.delete("view");
    searchQuery ? next.set("search", searchQuery) : next.delete("search");
    group !== "all" ? next.set("category", group) : next.delete("category");
    activity ? next.set("activity", activity) : next.delete("activity");
    next.delete("city");
    next.delete("page");
    const query = next.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [view, searchQuery, group, activity]);

  const { data: experiences = [], isLoading, error, refetch } = useQuery<any[]>({
    queryKey: ["/api/experiences?includeParticipants=true"],
    retry: 2,
    retryDelay: 1000,
  });
  const cityParam = siteCity && siteCity !== ALL_CITIES ? siteCity : undefined;
  const { data: ideas = [] } = useQuery<PublicIdea[]>({
    queryKey: [`/api/ideas/open${cityParam ? `?city=${encodeURIComponent(cityParam)}` : ""}`],
    retry: false,
  });
  // Live venue slots (Tim, 7 Dec): the same list and cache as Venues.
  const { data: openSlots = [] } = useQuery<ListedOpenSlot[]>({
    queryKey: ["/api/venue-open-slots"],
    retry: false,
    // Read again when Events opens after a minute: a slot that went live (its
    // venue approved) while the app was open stayed hidden until a reload.
    staleTime: 60 * 1000,
  });
  const { isGoing } = useMyBookings();
  const searching = searchQuery.trim().length > 0;
  const { data: communities = [] } = useQuery<Community[]>({
    queryKey: cityParam ? ["/api/community/groups", { city: cityParam }] : ["/api/community/groups"],
    enabled: searching,
    retry: false,
  });

  // I'm in, with the dates that work (Tim, 30 Nov; board L1b).
  const join = useIdeaJoin();
  const sayImIn = (idea: PublicIdea) => {
    // Already in: the idea page shows your dates and lets you change them.
    if (idea.joinedByMe) {
      setLocation(`/ideas/${idea.id}`);
      return;
    }
    join.start(idea, isAuthenticated);
  };

  const saveEvent = async (item: DeckItem): Promise<boolean> => {
    if (item.kind === "idea") {
      // Already in, or your own: the idea page shows it (and your dates).
      if (item.idea.mine || item.idea.joinedByMe) {
        setLocation(`/ideas/${item.id}`);
        return false;
      }
      sayImIn(item.idea as PublicIdea);
      return true;
    }
    if (item.kind === "slot") {
      // A slot is not saved to Plan: yes to it is Book, on the venue's page.
      setLocation(deckItemHref(item));
      return false;
    }
    if (!isAuthenticated) {
      toast({ title: "Log in to save", description: "Saved events go to your Plan once you're logged in." });
      return false;
    }
    try {
      await apiRequest("POST", `/api/saved-events/${item.id}`);
      queryClient.invalidateQueries({ queryKey: ["/api/saved-events"] });
      toast({ title: "Saved to Plan" });
      return true;
    } catch {
      toast({ title: "Not saved", description: "Try again.", variant: "destructive" });
      return false;
    }
  };

  const toggleFilter = (id: QuickFilter) => {
    if (id === "near" && !filters.has("near") && !here) {
      if (!navigator.geolocation) {
        toast({ title: "Near me is not available", description: "This browser can't share your location." });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setHere({ lat: position.coords.latitude, lng: position.coords.longitude });
          setFilters((current) => new Set(current).add("near"));
        },
        () => toast({ title: "Location not shared", description: "Allow location to see events near you." }),
        { timeout: 10000, maximumAge: 5 * 60 * 1000 },
      );
      return;
    }
    setFilters((current) => {
      const next = new Set(current);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  // ── What is shown ──────────────────────────────────────────────────────
  const list = Array.isArray(experiences) ? experiences : [];
  const inTheCity = list.filter((event) => inCity(cityOfEvent(event), siteCity));
  const inTheGroup = inTheCity.filter((event) => {
    if (activity) return eventMatchesActivity(event, activity);
    if (group === "all") return true;
    return (currentCategory(event.activity) ?? currentCategory(event.category)) === group;
  });
  const [weekendStart, weekendEnd] = weekendRange();
  const passesFilters = (event: any) => {
    if (filters.has("free") && priceOf(event) > 0) return false;
    if (filters.has("open") && spotsLeft(event) === 0) return false;
    if (filters.has("weekend")) {
      const start = eventStartsAt(event);
      if (!start || start < weekendStart || start >= weekendEnd) return false;
    }
    if (filters.has("near") && here) {
      const lat = Number(event.latitude);
      const lng = Number(event.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return false;
      if (distanceKm(here, { lat, lng }) > NEAR_KM) return false;
    }
    return true;
  };
  const { upcoming } = searchEvents(inTheGroup, searchQuery, "all");
  const shownEvents = upcoming.filter(passesFilters);

  const words = searchQuery.trim().toLowerCase();
  const ideasInGroup = (Array.isArray(ideas) ? ideas : []).filter((idea) => {
    if (activity) return idea.activity === activity;
    if (group === "all") return true;
    return (currentCategory(idea.activity) ?? currentCategory(idea.category)) === group;
  });
  const shownIdeas = searching
    ? ideasInGroup.filter((idea) => `${idea.title} ${idea.description ?? ""} ${eventCategoryLabel({ activity: idea.activity, category: idea.category })}`.toLowerCase().includes(words))
    : ideasInGroup;
  // Open slots: under All only (no activity to match), in the city, through
  // the same quick filters and search words as an event.
  const shownSlots = group !== "all" || activity
    ? []
    : liveSlotOccurrences(Array.isArray(openSlots) ? openSlots : [], localToday(), { perSlot: SLOT_DAYS_SHOWN, nowTime: localClock() })
      .filter((entry) => inCity(cityOfEvent({ city: entry.slot.venueCity }), siteCity))
      .filter((entry) => !searching || `${entry.slot.title} ${entry.slot.venueName ?? ""}`.toLowerCase().includes(words))
      .filter((entry) => passesFilters({
        ...slotWhen(entry),
        pricePerPerson: entry.slot.pricePerPerson,
        latitude: entry.slot.venueLatitude,
        longitude: entry.slot.venueLongitude,
      }));
  const shownCommunities = searching
    ? (Array.isArray(communities) ? communities : [])
      .filter((community) => !community.isPrivate)
      .filter((community) => `${community.name} ${community.description ?? ""} ${community.category ?? ""}`.toLowerCase().includes(words))
    : [];

  // The list, by day: "Sun 22 Nov". Open slots sit among the events of their day.
  const byDay = useMemo(() => {
    const entries: ListEntry[] = [
      ...shownEvents.map((event) => ({
        kind: "event" as const,
        key: event.id,
        at: eventStartsAt(event)?.getTime() ?? Number.MAX_SAFE_INTEGER,
        day: dayOf(event),
        event,
      })),
      ...shownSlots.map((entry) => ({
        kind: "slot" as const,
        key: `slot:${entry.key}`,
        at: eventStartsAt(slotWhen(entry))?.getTime() ?? Number.MAX_SAFE_INTEGER,
        day: dayOf(slotWhen(entry)),
        entry,
      })),
    ].sort((a, b) => a.at - b.at);
    const days: Array<{ day: string; items: ListEntry[] }> = [];
    for (const item of entries) {
      const day = item.day || "Date to be set";
      const last = days[days.length - 1];
      if (last && last.day === day) last.items.push(item);
      else days.push({ day, items: [item] });
    }
    return days;
  }, [shownEvents, shownSlots]);

  // Events, ideas and open slots in one deck, by date (Tim, 30 Nov: ideas
  // belong in the swipe cards; 7 Dec: so do Live slots).
  const deck: DeckItem[] = [
    ...shownEvents.map((event) => ({ kind: "event" as const, id: event.id, event, going: isGoing(event.id), at: eventStartsAt(event)?.getTime() ?? Number.MAX_SAFE_INTEGER })),
    ...shownIdeas.map((idea) => ({ kind: "idea" as const, id: idea.id, idea, at: ideaSortTime(idea) })),
    ...shownSlots.map((entry) => ({
      kind: "slot" as const,
      id: `slot:${entry.key}`,
      slot: entry.slot,
      day: entry.day,
      at: eventStartsAt(slotWhen(entry))?.getTime() ?? Number.MAX_SAFE_INTEGER,
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .map(({ at: _at, ...item }) => item as DeckItem);
  const cityTitle = siteCity === ALL_CITIES ? "everywhere" : `in ${siteCity}`;
  const otherCities = LIVE_CITIES.filter((city) => city.name !== siteCity);

  const pickGroup = (id: string) => {
    setGroup(id);
    setActivity("");
  };

  const openSearch = () => setSearchOpen(true);
  const clearSearch = () => {
    setSearchQuery("");
    setSearchOpen(false);
    setTab("all");
    setFilters(new Set());
  };

  // ── Pieces ─────────────────────────────────────────────────────────────
  const groupChips = (
    <div className="-mx-4 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="flex min-w-max gap-2" role="group" aria-label="Categories">
        {[{ id: "all", label: "All" }, ...EVENT_CATEGORIES].map((entry) => {
          const active = group === entry.id && !activity;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => pickGroup(entry.id)}
              aria-pressed={group === entry.id}
              className={`shrink-0 rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors ${
                group === entry.id
                  ? "border-primary bg-primary text-white"
                  : "border-gray-300 bg-white text-gray-800 hover:border-primary/50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
              } ${active ? "" : ""}`}
              data-testid={`events-group-${entry.id}`}
            >
              {entry.label}
            </button>
          );
        })}
      </div>
      {group !== "all" && (
        <div className="mt-2 flex min-w-max gap-1.5" role="group" aria-label="Activities">
          {activitiesOf(group).map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setActivity(activity === entry.id ? "" : entry.id)}
              aria-pressed={activity === entry.id}
              className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium ${
                activity === entry.id ? "border-primary bg-primary/10 text-primary" : "border-gray-200 bg-white text-gray-700 dark:bg-gray-900 dark:text-gray-300"
              }`}
              data-testid={`events-activity-${entry.id}`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const ideaCard = (idea: PublicIdea, dashed = false) => {
    const tone = toneOf(idea);
    const label = eventCategoryLabel({ activity: idea.activity, category: idea.category });
    const highlight = focusIdea === idea.id;
    return (
      <li
        key={idea.id}
        id={`idea-${idea.id}`}
        className={`flex items-center justify-between gap-3 rounded-2xl px-4 py-3 ${
          dashed ? "border-2 border-dashed border-primary/30 bg-white dark:bg-gray-900" : tone.soft
        } ${highlight ? "ring-2 ring-primary" : ""}`}
        data-testid={`idea-row-${idea.id}`}
      >
        {/* The whole row opens the idea (Tim, 30 Nov: only the small button worked). */}
        <Link href={`/ideas/${idea.id}`} className="min-w-0 flex-1" data-testid={`idea-open-${idea.id}`}>
          {!dashed && <p className={`text-xs font-semibold ${tone.text}`}>Idea{label ? ` · ${label}` : ""}</p>}
          <p className="truncate font-bold text-gray-950 dark:text-white">{idea.title}</p>
          <p className="truncate text-xs text-gray-600 dark:text-gray-400">
            {[
              ideaWhen(idea),
              idea.groupSizeMax ? `${idea.joinCount} of ${idea.groupSizeMax} in` : `${idea.joinCount} in`,
              idea.posterFirstName,
            ].filter(Boolean).join(" · ")}
          </p>
        </Link>
        {idea.mine ? (
          <span className="shrink-0 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 dark:bg-gray-800">Your idea</span>
        ) : (
          <button
            type="button"
            onClick={() => sayImIn(idea)}
            disabled={join.pending}
            aria-pressed={idea.joinedByMe}
            className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold transition-colors ${
              idea.joinedByMe
                ? "bg-primary text-white"
                : dashed
                  ? "border-2 border-primary text-primary hover:bg-primary/5"
                  : `bg-white ${tone.text} hover:bg-white/80 dark:bg-gray-900`
            }`}
            data-testid={`idea-im-in-${idea.id}`}
          >
            {idea.joinedByMe ? "You're in ✓" : "I'm in"}
          </button>
        )}
      </li>
    );
  };

  useEffect(() => {
    if (!focusIdea) return;
    window.requestAnimationFrame(() => document.getElementById(`idea-${focusIdea}`)?.scrollIntoView({ block: "center" }));
  }, [focusIdea, ideas]);

  // ── Error and loading ──────────────────────────────────────────────────
  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
        <Navigation />
        <div className="mx-auto max-w-2xl px-4 py-16 text-center">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Events could not load</h1>
          <p className="mt-2 text-gray-600">Check your connection and try again.</p>
          <Button className="mt-6 rounded-full" onClick={() => refetch()} data-testid="button-retry">Try again</Button>
        </div>
      </div>
    );
  }

  // ── Search results ─────────────────────────────────────────────────────
  if (searchOpen) {
    const counts = { events: shownEvents.length, ideas: shownIdeas.length, communities: shownCommunities.length };
    const all = counts.events + counts.ideas + counts.communities;
    const show = (part: Exclude<ResultTab, "all">) => tab === "all" || tab === part;
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
        <Navigation />
        <main className="mx-auto w-full max-w-2xl px-4 pb-16 pt-4" data-testid="events-search">
          <button type="button" onClick={clearSearch} className="flex items-center gap-1 text-sm font-semibold text-primary" data-testid="events-search-back">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <form className="mt-3" role="search" onSubmit={(event) => event.preventDefault()}>
            <div className="flex items-center gap-2 rounded-full border-2 border-primary bg-white px-4 dark:bg-gray-900">
              <Search className="h-4 w-4 text-gray-400" aria-hidden="true" />
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search events, ideas, communities"
                className="h-12 min-w-0 flex-1 bg-transparent text-base font-semibold text-gray-950 outline-none placeholder:font-normal placeholder:text-gray-400 dark:text-white"
                aria-label="Search events, ideas, communities"
                data-testid="events-search-input"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery("")} className="text-sm font-semibold text-gray-500" data-testid="events-search-clear">
                  Clear
                </button>
              )}
            </div>
          </form>

          {searching ? (
            <>
              <nav className="mt-4 flex gap-5 border-b text-sm" aria-label="Results">
                {([["all", "All", all], ["events", "Events", counts.events], ["ideas", "Ideas", counts.ideas], ["communities", "Communities", counts.communities]] as const).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    aria-current={tab === id ? "page" : undefined}
                    className={`-mb-px border-b-2 pb-2 ${tab === id ? "border-primary font-bold text-primary" : "border-transparent text-gray-600"}`}
                    data-testid={`events-tab-${id}`}
                  >
                    {label} {count}
                  </button>
                ))}
              </nav>
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filters">
                {QUICK_FILTERS.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    onClick={() => toggleFilter(filter.id)}
                    aria-pressed={filters.has(filter.id)}
                    className={`rounded-full border px-4 py-1.5 text-sm ${filters.has(filter.id) ? "border-primary bg-primary text-white" : "border-gray-300 bg-white text-gray-800 dark:bg-gray-900 dark:text-gray-200"}`}
                    data-testid={`events-filter-${filter.id}`}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>

              {show("events") && shownEvents.length > 0 && (
                <section className="mt-6">
                  <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-gray-500">Events · Book now</h2>
                  <ul className="space-y-3">
                    {shownEvents.slice(0, tab === "all" ? 6 : 60).map((event) => (
                      <EventRow
                        key={event.id}
                        event={event}
                        going={isGoing(event.id)}
                        sub={[dayOf(event), placeOf(event)].filter(Boolean).join(" · ")}
                        action={isGoing(event.id) ? (
                          <Link
                            href={eventHref(event)}
                            className="shrink-0 rounded-xl bg-emerald-100 px-3 py-2.5 text-sm font-bold text-emerald-700 hover:bg-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-300"
                            data-testid={`events-going-${event.id}`}
                          >
                            Going ✓
                          </Link>
                        ) : (
                          <Link
                            href={eventHref(event)}
                            className="shrink-0 rounded-xl bg-gray-950 px-3 py-2.5 text-sm font-bold text-white hover:bg-gray-800 dark:bg-white dark:text-gray-950"
                            data-testid={`events-book-${event.id}`}
                          >
                            {priceLabel(event)} · {priceOf(event) > 0 ? "Book" : "Join"}
                          </Link>
                        )}
                      />
                    ))}
                  </ul>
                </section>
              )}

              {show("ideas") && shownIdeas.length > 0 && (
                <section className="mt-6">
                  <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-gray-500">Ideas · Say you're in</h2>
                  <ul className="space-y-3">{shownIdeas.slice(0, tab === "all" ? 6 : 60).map((idea) => ideaCard(idea, true))}</ul>
                </section>
              )}

              {show("communities") && shownCommunities.length > 0 && (
                <section className="mt-6">
                  <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-gray-500">Communities</h2>
                  <ul className="space-y-3">
                    {shownCommunities.slice(0, tab === "all" ? 6 : 60).map((community) => (
                      <li key={community.id} className="flex items-center justify-between gap-3 rounded-2xl border bg-white px-4 py-3 dark:bg-gray-900" data-testid={`community-row-${community.id}`}>
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">{initials(community.name)}</span>
                          <span className="min-w-0">
                            <span className="block truncate font-bold text-gray-950 dark:text-white">{community.name}</span>
                            <span className="block truncate text-xs text-gray-500">
                              {[community.memberCount != null ? `${community.memberCount} members` : null, community.description].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                        </span>
                        <Link href="/community-hub?tab=groups" className="shrink-0 rounded-xl border-2 border-primary px-3 py-1.5 text-sm font-bold text-primary">View</Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {all === 0 && !isLoading && (
                <p className="mt-8 text-center text-gray-600" data-testid="events-search-empty">
                  Nothing for "{searchQuery.trim()}"{siteCity !== ALL_CITIES ? ` in ${siteCity}` : ""} yet.
                </p>
              )}

              <div className="mt-8 flex items-center justify-between gap-3 rounded-2xl bg-primary/10 px-4 py-3">
                <p className="text-sm">
                  <strong className="block text-gray-950 dark:text-white">Not what you wanted?</strong>
                  <span className="text-gray-700 dark:text-gray-300">Post your own {searchQuery.trim()} idea.</span>
                </p>
                <Button className="shrink-0 rounded-xl" onClick={() => setLocation("/create-experience?start=idea")} data-testid="events-search-start">
                  Start something
                </Button>
              </div>
            </>
          ) : (
            <p className="mt-6 text-sm text-gray-500">Type what you're looking for: an activity, a place, a community.</p>
          )}
        </main>
        {join.dialog}
      </div>
    );
  }

  // ── Happening in <city> ────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-5" data-testid="events-page">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-extrabold tracking-tight text-gray-950 dark:text-white sm:text-3xl" data-testid="events-title">
            Happening {cityTitle}
          </h1>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={openSearch}
              className="flex h-9 w-9 items-center justify-center rounded-full border bg-white text-gray-700 dark:bg-gray-900 dark:text-gray-200"
              aria-label="Search"
              data-testid="events-open-search"
            >
              <Search className="h-4 w-4" />
            </button>
            <div className="flex rounded-full bg-gray-200/80 p-1 text-sm dark:bg-gray-800" role="group" aria-label="View">
              {(["cards", "list"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setView(option)}
                  aria-pressed={view === option}
                  className={`rounded-full px-3 py-1 font-semibold ${view === option ? "bg-white text-primary shadow-sm dark:bg-gray-950" : "text-gray-600 dark:text-gray-400"}`}
                  data-testid={`events-view-${option}`}
                >
                  {option === "cards" ? "Cards" : "List"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4">{groupChips}</div>

        <section className="mt-5" aria-label="Events" data-testid={view === "cards" ? "events-cards" : "events-list"}>
          {isLoading ? (
            <p className="text-sm text-gray-500">Loading events…</p>
          ) : view === "cards" ? (
            <EventDeck
              items={deck}
              onSave={saveEvent}
              emptyAction={<Button className="rounded-full" onClick={() => setView("list")}>Back to the list</Button>}
            />
          ) : byDay.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-white p-6 text-center dark:bg-gray-900" data-testid="events-empty">
              <p className="font-semibold text-gray-900 dark:text-white">No events {group === "all" ? "" : "in this category "}{cityTitle} yet</p>
              <p className="mt-1 text-sm text-gray-500">Post an idea and see who wants to join.</p>
            </div>
          ) : (
            <div className="space-y-5">
              {byDay.map(({ day, items }) => (
                <div key={day}>
                  <h2 className="mb-2 text-sm font-bold text-gray-600 dark:text-gray-400">{day}</h2>
                  <ul className="space-y-3">
                    {items.map((item) => item.kind === "event"
                      ? <EventRow key={item.key} event={item.event} going={isGoing(item.event.id)} />
                      : <SlotRow key={item.key} slot={item.entry.slot} day={item.entry.day} />)}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="mt-8" aria-labelledby="ideas-heading" data-testid="events-ideas">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id="ideas-heading" className="text-lg font-extrabold text-gray-950 dark:text-white">Ideas looking for people</h2>
            <button
              type="button"
              onClick={() => setLocation("/create-experience?start=idea")}
              className="shrink-0 rounded-full border-2 border-primary px-3 py-1 text-sm font-bold text-primary hover:bg-primary/5"
              data-testid="events-ideas-start"
            >
              + Start something
            </button>
          </div>
          {shownIdeas.length === 0 ? (
            <p className="rounded-2xl border border-dashed bg-white px-4 py-4 text-sm text-gray-500 dark:bg-gray-900">
              No ideas {cityTitle} yet. Have one? Post it and see who's in.
            </p>
          ) : (
            <ul className="space-y-2">{shownIdeas.slice(0, 8).map((idea) => ideaCard(idea))}</ul>
          )}
        </section>

        <section className="mt-8" aria-labelledby="cities-heading">
          <h2 id="cities-heading" className="mb-3 text-lg font-extrabold text-gray-950 dark:text-white">Other cities</h2>
          <div className="flex flex-wrap gap-2">
            {otherCities.map((city) => (
              <button
                key={city.slug}
                type="button"
                onClick={() => setSiteCity(city.name)}
                className="rounded-full border bg-white px-4 py-1.5 text-sm font-semibold text-gray-800 hover:border-primary/50 dark:bg-gray-900 dark:text-gray-200"
                data-testid={`events-city-${city.slug}`}
              >
                {city.name}
              </button>
            ))}
            {siteCity !== ALL_CITIES && (
              <button
                type="button"
                onClick={() => setSiteCity(ALL_CITIES)}
                className="rounded-full border bg-white px-4 py-1.5 text-sm font-semibold text-gray-800 hover:border-primary/50 dark:bg-gray-900 dark:text-gray-200"
                data-testid="events-city-all"
              >
                All cities
              </button>
            )}
          </div>
        </section>

        <div className="mt-10 flex justify-center">
          <Button
            className="h-12 rounded-full px-7 text-base font-bold"
            onClick={() => setLocation("/create-experience")}
            data-testid="events-start-your-own"
          >
            <Plus className="mr-1.5 h-5 w-5" /> Start your own
          </Button>
        </div>
      </main>
      {join.dialog}
    </div>
  );
}
