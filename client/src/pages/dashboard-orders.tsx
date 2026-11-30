import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { OrganiserShell } from "@/components/dashboard/OrganiserShell";
import { formatEventWhen } from "@shared/eventTime";

type OrganiserEvent = {
  id: string;
  title: string;
  slug?: string | null;
  status?: string | null;
  lifecycleStatus?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  startTime?: string | null;
  currentParticipants?: number | null;
  maxParticipants?: number | null;
};

function startsAt(event: OrganiserEvent): number {
  const time = event.startDate ? new Date(event.startDate).getTime() : Number.NaN;
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
}

function hasEnded(event: OrganiserEvent, now: number): boolean {
  const end = event.endDate || event.startDate;
  if (!end) return false;
  // The whole last day still counts as upcoming.
  return new Date(end).getTime() + 24 * 60 * 60 * 1000 < now;
}

/**
 * Orders in the organiser menu (Tim, 29 Nov: "I can no longer find Orders").
 * Every event, coming first, each opening its own Orders | People | Details.
 */
export default function DashboardOrders() {
  const { data: events = [], isLoading } = useQuery<OrganiserEvent[]>({
    queryKey: ["/api/creator/experiences"],
  });
  const now = Date.now();
  const list = (Array.isArray(events) ? events : []).filter((event) => event.status !== "draft");
  // A cancelled event is not coming up: it is listed with the past ones.
  const isOver = (event: OrganiserEvent) => hasEnded(event, now) || event.status === "cancelled" || event.lifecycleStatus === "cancelled";
  const upcoming = list.filter((event) => !isOver(event)).sort((a, b) => startsAt(a) - startsAt(b));
  const past = list.filter(isOver).sort((a, b) => startsAt(b) - startsAt(a));

  const row = (event: OrganiserEvent) => {
    const booked = Number(event.currentParticipants ?? 0);
    const cancelled = event.status === "cancelled" || event.lifecycleStatus === "cancelled";
    return (
      <li key={event.id}>
        <Link
          href={`/dashboard/events/${event.id}`}
          className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800"
          data-testid={`orders-event-${event.id}`}
        >
          <span className="min-w-0">
            <span className="block truncate font-semibold text-gray-900 dark:text-white">{event.title}</span>
            <span className="block text-xs text-gray-500">
              {event.startDate ? formatEventWhen(event as any, { weekday: true }) : "No date yet"}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-sm">
            {cancelled
              ? <Badge className="bg-gray-100 text-gray-600">Cancelled</Badge>
              : <span className="text-gray-700 dark:text-gray-300">{booked}{event.maxParticipants ? ` of ${event.maxParticipants}` : ""} booked</span>}
            <ChevronRight className="h-4 w-4 text-gray-400" />
          </span>
        </Link>
      </li>
    );
  };

  return (
    <OrganiserShell>
      <h1 className="mb-5 text-2xl font-bold text-gray-900 dark:text-white" data-testid="organiser-section-title">Orders</h1>
      {isLoading ? (
        <p className="text-sm text-gray-500">Loading your events…</p>
      ) : list.length === 0 ? (
        <Card><CardContent className="p-6 text-center text-sm text-gray-500">No events yet, so no orders yet.</CardContent></Card>
      ) : (
        <div className="space-y-6">
          {[["Coming up", upcoming], ["Past and cancelled", past]].map(([label, items]) => (items as OrganiserEvent[]).length > 0 && (
            <section key={label as string}>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">{label as string}</h2>
              <Card className="overflow-hidden">
                <ul className="divide-y">{(items as OrganiserEvent[]).map(row)}</ul>
              </Card>
            </section>
          ))}
        </div>
      )}
    </OrganiserShell>
  );
}
