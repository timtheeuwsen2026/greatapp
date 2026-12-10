import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { MessageCircle } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { normalizeImageUrl } from "@/lib/utils";

type Person = {
  userId?: string | null;
  avatarUrl: string | null;
  firstName: string | null;
  displayName: string | null;
  instagram?: string | null;
};

type PeopleData = { participants: Person[]; totalCount: number };

/** First name only: the list is a glance at who is going, not a directory. */
function firstNameOf(person: Person): string {
  const name = (person.firstName || person.displayName || "").trim();
  return name.split(/\s+/)[0] || "Guest";
}

/**
 * Who is going, in one compact list (Tim, 8 Dec), instead of three big blocks
 * ("Meet Other Participants", "Connect Before You Book", "Current
 * Participants") that each counted and listed people their own way.
 *
 * One count above it, one row per person (small photo, first name, Instagram
 * when we know it), "+N more" for the people without a row, and one chat
 * button. The rows come from the same rule as the count (summariseJoined on
 * the server): test bookings and cancelled ones are in neither. A person
 * without a usable name, guests on someone else's booking, and everyone when
 * the organiser keeps names private, are in the "+N more".
 */
export default function EventPeople({
  experienceId,
  countLabel,
  namesPrivate = false,
  chatLabel,
  onChat,
  emptyText = "Nobody has joined yet.",
}: {
  /** The event's id (not its slug). */
  experienceId: string;
  /** "3 of 10 joined", worked out by the page from the event's live count. */
  countLabel: string;
  namesPrivate?: boolean;
  chatLabel?: string;
  onChat?: () => void;
  emptyText?: string;
}) {
  const { data, isLoading } = useQuery<PeopleData>({
    queryKey: ["/api/experiences", experienceId, "social-proof", "list"],
    queryFn: async () => {
      const res = await fetch(`/api/experiences/${encodeURIComponent(experienceId)}/social-proof?limit=50`);
      if (!res.ok) throw new Error("Could not load who is going");
      return res.json();
    },
    enabled: !!experienceId,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const total = Math.max(0, Number(data?.totalCount) || 0);
  const rows = namesPrivate ? [] : (data?.participants ?? []).slice(0, total || undefined);
  const more = Math.max(0, total - rows.length);

  return (
    <section className="mb-8" data-testid="event-people">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-gray-900" data-testid="event-people-count">
          {countLabel}
        </h2>
        {onChat && chatLabel && (
          <Button variant="outline" size="sm" onClick={onChat} className="shrink-0" data-testid="button-event-people-chat">
            <MessageCircle className="mr-2 h-4 w-4" />
            {chatLabel}
          </Button>
        )}
      </div>

      {isLoading ? (
        <p className="text-sm text-gray-500">Loading who is going…</p>
      ) : total === 0 ? (
        <p className="text-sm text-gray-600" data-testid="event-people-empty">{emptyText}</p>
      ) : (
        <>
          {rows.length > 0 && (
            <ul className="divide-y divide-gray-100" data-testid="event-people-list">
              {rows.map((person, index) => {
                const name = firstNameOf(person);
                const photo = normalizeImageUrl(person.avatarUrl || "") || undefined;
                const handle = person.instagram || null;
                return (
                  <li key={person.userId || index} className="flex items-center gap-3 py-2" data-testid="event-people-row">
                    <Avatar className="h-8 w-8">
                      <AvatarImage src={photo} alt="" />
                      <AvatarFallback className="bg-gray-100 text-xs font-semibold text-gray-700">
                        {name.slice(0, 1).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    {person.userId ? (
                      <Link href={`/community/profile/${person.userId}`} className="font-medium text-gray-900 hover:underline">
                        {name}
                      </Link>
                    ) : (
                      <span className="font-medium text-gray-900">{name}</span>
                    )}
                    {handle && (
                      <a
                        href={`https://instagram.com/${handle.slice(1)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate text-sm text-gray-600 hover:underline"
                        data-testid="event-people-instagram"
                      >
                        {handle}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {more > 0 && (
            <p className="mt-2 text-sm text-gray-600" data-testid="event-people-more">
              {rows.length > 0 ? `+${more} more` : namesPrivate ? "Names are private for this event." : `${more} ${more === 1 ? "person" : "people"}`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
