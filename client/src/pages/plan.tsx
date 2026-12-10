import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Bookmark, CalendarDays, ChevronRight, Lightbulb, PencilLine, Plus, Ticket } from "lucide-react";
import Navigation from "@/components/navigation";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { formatEventWhen } from "@shared/eventTime";
import { eventCategoryLabel } from "@shared/eventCategories";
import { isConceptDraft } from "@shared/conceptIdea";
import { isBookingStanding, participantStatus } from "@shared/participantStatus";
import { MySlotBookings } from "@/components/events/MySlotBookings";

/** The start flow that already works in the app (Create experience). */
const START_HREF = "/create-experience";
const IDEA_DRAFT_HREF = "/create-experience?start=idea&draft=";

type BookingRow = {
  id: string;
  status?: string | null;
  cancelledAt?: string | null;
  numberOfParticipants?: number | null;
  ticketQuantity?: number | null;
  experience: {
    id: string;
    slug?: string | null;
    title: string;
    startDate?: string | null;
    endDate?: string | null;
    startTime?: string | null;
    endTime?: string | null;
    city?: string | null;
    location?: string | null;
    lifecycleStatus?: string | null;
    status?: string | null;
  } | null;
};

type JoinedIdea = {
  id: string;
  title: string;
  city: string | null;
  activity: string | null;
  category: string | null;
  estimatedStart: string | null;
  joinCount: number;
  posterFirstName: string | null;
};

type DraftRow = {
  id: string;
  title?: string | null;
  concept?: unknown;
  updatedAt?: string | null;
  startDate?: string | null;
};

function isUpcoming(experience: BookingRow["experience"], now: number): boolean {
  if (!experience) return false;
  const end = experience.endDate || experience.startDate;
  if (!end) return true;
  return new Date(end).getTime() + 24 * 60 * 60 * 1000 >= now;
}

function Section({ title, icon: Icon, children, testId, empty }: {
  title: string;
  icon: typeof Ticket;
  children: React.ReactNode;
  testId: string;
  empty?: React.ReactNode;
}) {
  return (
    <section className="mt-7" data-testid={testId}>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-gray-500">
        <Icon className="h-4 w-4" aria-hidden="true" /> {title}
      </h2>
      {empty ?? <ul className="divide-y overflow-hidden rounded-2xl border bg-white dark:bg-gray-900">{children}</ul>}
    </section>
  );
}

function Row({ href, title, sub, tag, testId }: { href: string; title: string; sub?: string | null; tag?: string | null; testId: string }) {
  return (
    <li>
      <Link href={href} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800" data-testid={testId}>
        <span className="min-w-0">
          {tag && <span className="block text-xs font-semibold text-primary">{tag}</span>}
          <span className="block truncate font-semibold text-gray-900 dark:text-white">{title}</span>
          {sub && <span className="block truncate text-xs text-gray-500">{sub}</span>}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
      </Link>
    </li>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-2xl border border-dashed bg-white px-4 py-4 text-sm text-gray-500 dark:bg-gray-900">{children}</p>;
}

/**
 * Plan (Tim, 29 Nov; board PL1): one page with what you are going to, the ideas
 * you said you're in on, and what you are still making. Start something is at
 * the top. Personal and group plans and goals come later.
 */
export default function PlanPage() {
  const [, navigate] = useLocation();
  const { isAuthenticated, isLoading: authLoading } = useAuth();

  const { data: bookings = [], isLoading: bookingsLoading } = useQuery<BookingRow[]>({
    queryKey: ["/api/bookings/my-bookings"],
    enabled: isAuthenticated,
  });
  const { data: ideas = [], isLoading: ideasLoading } = useQuery<JoinedIdea[]>({
    queryKey: ["/api/ideas/joined"],
    enabled: isAuthenticated,
  });
  const { data: saved = [] } = useQuery<any[]>({
    queryKey: ["/api/saved-events"],
    enabled: isAuthenticated,
  });
  const { data: drafts = [], isLoading: draftsLoading } = useQuery<DraftRow[]>({
    queryKey: ["/api/experience-drafts"],
    enabled: isAuthenticated,
  });

  const now = Date.now();
  const tickets = (Array.isArray(bookings) ? bookings : [])
    // The same rule as My bookings: a booking stands unless it was cancelled, refunded or failed.
    .filter((booking) => isBookingStanding(booking)
      && booking.experience?.status !== "cancelled" && booking.experience?.lifecycleStatus !== "cancelled"
      && isUpcoming(booking.experience, now))
    .sort((a, b) => new Date(a.experience?.startDate ?? 0).getTime() - new Date(b.experience?.startDate ?? 0).getTime());
  const myDrafts = (Array.isArray(drafts) ? drafts : [])
    .slice()
    .sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());

  const header = (
    <div className="flex items-center justify-between gap-3">
      <h1 className="text-3xl font-extrabold tracking-tight text-gray-950 dark:text-white">Plan</h1>
      <Button
        type="button"
        size="icon"
        className="h-11 w-11 rounded-full"
        onClick={() => navigate(START_HREF)}
        aria-label="Start something"
        data-testid="plan-plus"
      >
        <Plus className="h-5 w-5" />
      </Button>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto w-full max-w-2xl px-4 pb-16 pt-6" data-testid="plan-page">
        {header}
        <button
          type="button"
          onClick={() => navigate(START_HREF)}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/40 bg-primary/5 px-4 py-4 text-base font-bold text-primary hover:bg-primary/10"
          data-testid="plan-start-something"
        >
          <Plus className="h-5 w-5" /> Start something
        </button>

        {!authLoading && !isAuthenticated ? (
          <div className="mt-8 rounded-2xl border bg-white p-6 text-center dark:bg-gray-900" data-testid="plan-logged-out">
            <p className="font-semibold text-gray-900 dark:text-white">Log in to see your plan</p>
            <p className="mt-1 text-sm text-gray-500">Your tickets, the ideas you're in on and your drafts, in one place.</p>
            <Button asChild className="mt-4 rounded-full">
              <a href="/login?returnTo=/plan">Log in</a>
            </Button>
          </div>
        ) : (
          <>
            <Section
              title="My tickets"
              icon={Ticket}
              testId="plan-tickets"
              empty={bookingsLoading ? <Empty>Loading…</Empty> : tickets.length === 0 ? (
                <Empty>No upcoming tickets. <Link href="/experiences" className="font-medium text-primary hover:underline">Find an event</Link></Empty>
              ) : undefined}
            >
              {tickets.map((booking) => {
                const event = booking.experience!;
                const count = Number(booking.ticketQuantity ?? booking.numberOfParticipants ?? 1);
                return (
                  <Row
                    key={booking.id}
                    // The ticket itself, with its code (Tim, 7 Dec), not the event page.
                    href={`/my-bookings?booking=${encodeURIComponent(booking.id)}`}
                    title={event.title}
                    sub={[formatEventWhen(event as any, { weekday: true }), event.city || event.location, count > 1 ? `${count} tickets` : null].filter(Boolean).join(" · ")}
                    // The one status wording, as on My bookings and the event page.
                    tag={participantStatus(booking, event).label}
                    testId={`plan-ticket-${booking.id}`}
                  />
                );
              })}
            </Section>

            {/* Times booked on venues' open slots (La Huella, 10 Dec). */}
            <MySlotBookings enabled={isAuthenticated} />

            {/* Swiped right on Events, Cards view. Only events still to come, not already booked. */}
            {(() => {
              const booked = new Set(tickets.map((booking) => booking.experience?.id));
              const upcomingSaved = (Array.isArray(saved) ? saved : [])
                .filter((event) => event.status !== "cancelled" && !booked.has(event.id) && isUpcoming(event, now));
              return upcomingSaved.length > 0 && (
                <Section title="Saved" icon={Bookmark} testId="plan-saved">
                  {upcomingSaved.map((event) => (
                    <Row
                      key={event.id}
                      href={`/e/${event.slug || event.id}`}
                      title={event.title}
                      sub={[formatEventWhen(event, { weekday: true }), event.location].filter(Boolean).join(" · ")}
                      tag="Saved"
                      testId={`plan-saved-${event.id}`}
                    />
                  ))}
                </Section>
              );
            })()}

            <Section
              title="Ideas I'm in on"
              icon={Lightbulb}
              testId="plan-ideas"
              empty={ideasLoading ? <Empty>Loading…</Empty> : ideas.length === 0 ? (
                <Empty>Say "I'm in" to an idea on <Link href="/experiences" className="font-medium text-primary hover:underline">Events</Link> and it shows here.</Empty>
              ) : undefined}
            >
              {ideas.map((idea) => (
                <Row
                  key={idea.id}
                  href={`/experiences?idea=${idea.id}`}
                  title={idea.title}
                  sub={[
                    idea.estimatedStart ? new Date(idea.estimatedStart).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "Date not decided yet",
                    idea.city,
                    `${idea.joinCount} in`,
                    idea.posterFirstName ? `by ${idea.posterFirstName}` : null,
                  ].filter(Boolean).join(" · ")}
                  tag={eventCategoryLabel({ activity: idea.activity, category: idea.category } as any) || "Idea"}
                  testId={`plan-idea-${idea.id}`}
                />
              ))}
            </Section>

            <Section
              title="My drafts"
              icon={PencilLine}
              testId="plan-drafts"
              empty={draftsLoading ? <Empty>Loading…</Empty> : myDrafts.length === 0 ? (
                <Empty>Nothing in progress. Tap Start something to begin.</Empty>
              ) : undefined}
            >
              {myDrafts.map((draft) => {
                const idea = isConceptDraft(draft as any);
                return (
                  <Row
                    key={draft.id}
                    href={idea ? `${IDEA_DRAFT_HREF}${encodeURIComponent(draft.id)}` : `/event-builder/${draft.id}`}
                    title={draft.title?.trim() || "Untitled"}
                    sub={draft.updatedAt ? `Changed ${new Date(draft.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : null}
                    tag={idea ? ((draft.concept as any)?.sentAt ? "Posted idea" : "Idea") : "Event draft"}
                    testId={`plan-draft-${draft.id}`}
                  />
                );
              })}
            </Section>

            <p className="mt-8 flex items-center gap-2 text-xs text-gray-400">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" /> Personal and group plans come later.
            </p>
          </>
        )}
      </main>
    </div>
  );
}
