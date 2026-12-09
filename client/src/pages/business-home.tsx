import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CalendarPlus, Handshake, Heart, MessageCircle, Star } from "lucide-react";
import Navigation from "@/components/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/useAuth";
import { B2B_TABS } from "@/lib/appMode";
import { venueScheduleHref } from "@/lib/b2bPlan";

type DealRoomRow = {
  id: string;
  title?: string | null;
  status?: string | null;
  lastMessageAt?: string | null;
  hasUnread?: boolean;
  counterpart?: { name?: string | null } | null;
};

type Suggestion = { id: string; title: string; tag?: string; detail?: string; href?: string; location?: string | null };

const TAB_ICON: Record<string, typeof Heart> = {
  match: Heart,
  plan: CalendarPlus,
  deals: MessageCircle,
  promote: Star,
};

const OPEN_ROOM = (room: DealRoomRow) => !["closed", "declined", "cancelled", "archived"].includes(String(room.status ?? "open"));

/**
 * B2B Home (point 79, board T1): what needs you today, new matches and open
 * deals, for organisers, venues, brands and promoters. The first tab of the
 * B2B tab bar; the switch in the profile menu opens it.
 */
export default function BusinessHome() {
  const { user, isAuthenticated } = useAuth();
  const roles: string[] = (user as any)?.roles ?? [];
  const isVenue = roles.includes("venue_provider");

  const rooms = useQuery<DealRoomRow[]>({ queryKey: ["/api/deal-rooms"], enabled: isAuthenticated });
  const suggestions = useQuery<{ suggestions: Suggestion[] }>({
    queryKey: ["/api/collab/suggestions"],
    enabled: isAuthenticated,
    retry: false,
  });

  const openRooms = (rooms.data ?? []).filter(OPEN_ROOM);
  const unread = openRooms.filter((room) => room.hasUnread);
  const matches = (suggestions.data?.suggestions ?? []).slice(0, 3);
  const firstName = user?.firstName || "";

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-6" data-testid="business-home">
        <header>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            {firstName ? `Hi ${firstName}` : "Your business"}
          </h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">What needs you today, new matches and open deals.</p>
        </header>

        {/* On a laptop there is no tab bar: the same five places as tiles. */}
        <nav className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="B2B">
          {B2B_TABS.filter((tab) => tab.id !== "home").map((tab) => {
            const Icon = TAB_ICON[tab.id] ?? Handshake;
            return (
              <Link
                key={tab.id}
                href={tab.href}
                className="flex items-center gap-2 rounded-xl border bg-white px-3 py-3 text-sm font-semibold text-gray-800 hover:border-primary/40 hover:text-primary dark:bg-gray-900 dark:text-gray-100"
                data-testid={`business-tile-${tab.id}`}
              >
                <Icon className="h-4 w-4 text-primary" />
                {tab.label}
              </Link>
            );
          })}
        </nav>

        <section className="space-y-2" data-testid="business-needs-you">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">Needs you today</h2>
          {rooms.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : unread.length === 0 && !isVenue ? (
            <Card><CardContent className="py-5 text-sm text-gray-600">Nothing waiting. New messages in your deal rooms show here.</CardContent></Card>
          ) : (
            <div className="space-y-2">
              {unread.map((room) => (
                <Link
                  key={room.id}
                  href={`/deal-rooms/${room.id}`}
                  className="flex items-center gap-3 rounded-xl border bg-white px-4 py-3 hover:border-primary/40 dark:bg-gray-900"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{room.title || "Deal room"}</span>
                    <span className="block truncate text-xs text-gray-500">New message{room.counterpart?.name ? ` from ${room.counterpart.name}` : ""}</span>
                  </span>
                  <span className="text-xs font-semibold text-primary">Reply</span>
                </Link>
              ))}
              {isVenue && (
                <Link
                  href={venueScheduleHref()}
                  className="flex items-center gap-3 rounded-xl border bg-white px-4 py-3 hover:border-primary/40 dark:bg-gray-900"
                  data-testid="business-open-slot"
                >
                  <CalendarClock className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">Your schedule</span>
                    <span className="block text-xs text-gray-500">Open a slot, block a day, check what is booked</span>
                  </span>
                  <span className="text-xs font-semibold text-primary">Open</span>
                </Link>
              )}
            </div>
          )}
        </section>

        <section className="space-y-2" data-testid="business-matches">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">New matches</h2>
            <Link href="/match" className="text-sm font-semibold text-primary">Open Match</Link>
          </div>
          {suggestions.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : matches.length === 0 ? (
            <Card><CardContent className="py-5 text-sm text-gray-600">No new matches yet. Open Match to see venues, communities, brands and collab ideas.</CardContent></Card>
          ) : (
            <div className="space-y-2">
              {matches.map((match) => (
                <Link
                  key={match.id}
                  href={match.href || "/match"}
                  className="block rounded-xl border bg-white px-4 py-3 hover:border-primary/40 dark:bg-gray-900"
                >
                  <span className="block truncate text-sm font-semibold">{match.title}</span>
                  <span className="block truncate text-xs text-gray-500">{[match.tag, match.location, match.detail].filter(Boolean).join(" · ")}</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2" data-testid="business-open-deals">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">Open deals</h2>
            <Link href="/deal-rooms" className="text-sm font-semibold text-primary">All deals</Link>
          </div>
          {rooms.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : openRooms.length === 0 ? (
            <Card>
              <CardContent className="flex items-center justify-between gap-3 py-5 text-sm text-gray-600">
                <span>No open deals. A match opens a deal room with the chat.</span>
                <Button asChild size="sm" variant="outline"><Link href="/match">Find a match</Link></Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {openRooms.slice(0, 5).map((room) => (
                <Link
                  key={room.id}
                  href={`/deal-rooms/${room.id}`}
                  className="flex items-center gap-3 rounded-xl border bg-white px-4 py-3 hover:border-primary/40 dark:bg-gray-900"
                >
                  <Handshake className="h-4 w-4 shrink-0 text-gray-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{room.title || "Deal room"}</span>
                    <span className="block truncate text-xs text-gray-500">{room.counterpart?.name || "Partner"}</span>
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
