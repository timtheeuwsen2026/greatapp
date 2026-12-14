import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, Check, Copy, Gift, Link2, LogIn, MapPin, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import { currencySymbol } from "@/lib/money";
import { formatEventStart } from "@shared/eventTime";
import type { PromoteEvent, PromoteReward } from "@shared/promoteEvents";

/**
 * The top of the Promote page (Tim, 14 Dec, D6 "event cards first"): every
 * live event as a card with what you earn per booking through your own link,
 * and a "Get my link" button. The same for participants and business roles;
 * logged out, the cards show and "Get my link" asks to log in.
 */

function formatAmount(amount: number, currency: string): string {
  const whole = Math.abs(amount - Math.round(amount)) < 0.005;
  return `${currencySymbol(currency)}${whole ? Math.round(amount) : amount.toFixed(2)}`;
}

function formatPct(pct: number): string {
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

/** "You earn €3 per ticket", in one line, or null when the event pays nothing. */
export function promoteRewardLine(reward: PromoteReward): { headline: string; detail?: string } | null {
  if (reward.kind === "per_ticket") {
    return {
      headline: `You earn ${reward.varies ? "from " : ""}${formatAmount(reward.amountPerTicket, reward.currency)} per ticket`,
      detail: `${formatPct(reward.pct)}% of each ticket booked through your link`,
    };
  }
  if (reward.kind === "milestone") {
    return {
      headline: `Bring ${reward.friends} friend${reward.friends === 1 ? "" : "s"}, get ${reward.reward}`,
      detail: "Counted from bookings through your link",
    };
  }
  return null;
}

function placeLine(event: PromoteEvent): string {
  const where = event.location || event.city || "";
  if (!event.venueName || where.includes(event.venueName)) return where;
  return where ? `${event.venueName}, ${where}` : event.venueName;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function PromoteEventCard({ event, loggedIn }: { event: PromoteEvent; loggedIn: boolean }) {
  const queryClient = useQueryClient();
  const [link, setLink] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [askLogin, setAskLogin] = useState(false);
  const reward = promoteRewardLine(event.reward);
  const when = formatEventStart(event, { weekday: true });
  const place = placeLine(event);
  const eventHref = `/experience/${event.slug || event.id}`;

  const flashCopied = () => {
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getLink = async () => {
    if (!loggedIn) {
      setAskLogin(true);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await apiRequest("POST", "/api/me/ensure-referral-code", { experienceId: event.id });
      const data = await response.json() as { referralLink?: string };
      if (!data.referralLink) throw new Error("no link");
      setLink(data.referralLink);
      // The link registers the event as one you promote: the lists below show it.
      queryClient.invalidateQueries({ queryKey: ["/api/promoter/experiences"] });
      queryClient.invalidateQueries({ queryKey: ["/api/me/impact-stats"] });
      if (await copyText(data.referralLink)) flashCopied();
    } catch {
      setError("Your link could not be made. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const share = async () => {
    if (!link) return;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: event.title, text: event.title, url: link });
      } catch {
        // Closing the share sheet is not an error.
      }
      return;
    }
    if (await copyText(link)) flashCopied();
  };

  return (
    <article
      className="flex flex-col overflow-hidden rounded-2xl border bg-white shadow-sm dark:border-gray-800 dark:bg-gray-900"
      data-testid={`promote-event-${event.id}`}
    >
      <a href={eventHref} className="block aspect-[16/9] w-full overflow-hidden bg-muted">
        {event.coverImageUrl ? (
          <img src={event.coverImageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-primary/10 to-secondary/10" />
        )}
      </a>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="min-w-0">
          <h3 className="line-clamp-2 font-semibold leading-snug text-gray-900 dark:text-white">
            <a href={eventHref} className="hover:underline">{event.title}</a>
          </h3>
          <div className="mt-1 space-y-0.5 text-sm text-muted-foreground">
            {when && (
              <p className="flex items-center gap-1.5"><Calendar className="h-3.5 w-3.5 shrink-0" />{when}</p>
            )}
            {place && (
              <p className="flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{place}</span></p>
            )}
          </div>
        </div>

        {reward ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 dark:border-emerald-900 dark:bg-emerald-950/30" data-testid="promote-reward">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-900 dark:text-emerald-100">
              <Gift className="h-4 w-4 shrink-0" />{reward.headline}
            </p>
            {reward.detail && <p className="mt-0.5 text-xs text-emerald-800/80 dark:text-emerald-200/80">{reward.detail}</p>}
          </div>
        ) : (
          <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground" data-testid="promote-reward-none">
            No reward on this event yet. Your link still counts the clicks and bookings you bring.
          </p>
        )}

        <div className="mt-auto space-y-2">
          {link ? (
            <>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-3 py-2 text-xs" data-testid="promote-link">{link}</code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => { if (await copyText(link)) flashCopied(); }}
                  aria-label="Copy link"
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
              <Button type="button" className="w-full" onClick={share}>
                <Share2 className="mr-2 h-4 w-4" />Share
              </Button>
              {copied && <p className="text-xs text-emerald-700 dark:text-emerald-300" role="status">Link copied</p>}
            </>
          ) : askLogin ? (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm" role="status">
              <p className="mb-2 text-gray-800 dark:text-gray-200">Log in to get your own link for this event.</p>
              <Button asChild size="sm" className="w-full">
                <a href={`/login?returnTo=${encodeURIComponent("/promoter")}`}><LogIn className="mr-2 h-4 w-4" />Log in</a>
              </Button>
            </div>
          ) : (
            <Button type="button" className="w-full" onClick={getLink} disabled={loading}>
              <Link2 className="mr-2 h-4 w-4" />{loading ? "Getting your link..." : "Get my link"}
            </Button>
          )}
          {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        </div>
      </div>
    </article>
  );
}

export default function PromoteEventsSection({ loggedIn }: { loggedIn: boolean }) {
  const { data: events, isLoading, isError } = useQuery<PromoteEvent[]>({
    queryKey: ["/api/promote/events"],
  });

  return (
    <section className="mb-10" aria-labelledby="promote-events-heading" data-testid="promote-events">
      <h2 id="promote-events-heading" className="mb-3 text-lg font-bold text-gray-900 dark:text-white">Live events</h2>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-72 w-full rounded-2xl" />)}
        </div>
      ) : isError ? (
        <p className="text-sm text-muted-foreground">The events could not be loaded. Please refresh the page.</p>
      ) : !events?.length ? (
        <p className="rounded-2xl border bg-white p-6 text-center text-sm text-muted-foreground dark:bg-gray-900">
          No live events right now. New events show here as soon as they are published.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((event) => <PromoteEventCard key={event.id} event={event} loggedIn={loggedIn} />)}
        </div>
      )}
    </section>
  );
}
