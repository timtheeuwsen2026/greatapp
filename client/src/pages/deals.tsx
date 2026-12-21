import type { ReactNode } from "react";
import { useEffect } from "react";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Handshake } from "lucide-react";
import Navigation from "@/components/navigation";
import PartnerToolingGate from "@/components/PartnerToolingGate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { OrganiserShell } from "@/components/dashboard/OrganiserShell";
import { VenueShell } from "@/components/dashboard/VenueShell";
import { PromoterShell } from "@/components/dashboard/PromoterShell";
import { BrandShell, ProviderShell } from "@/components/dashboard/BrandShell";
import { SentVenueInviteCard } from "@/components/deals/VenueDealPanel";
import { useAuth } from "@/hooks/useAuth";
import { useAppMode, type AppMode } from "@/lib/appMode";
import { DealRoom } from "@/pages/deal-rooms";
import {
  DEAL_STEPS,
  dealSteps,
  groupDealThreads,
  type DealThread,
  type DealsResponse,
} from "@shared/dealThreads";

export type DealsShell = "organiser" | "venue" | "promoter" | "brand" | "provider" | null;

/**
 * Whose side menu the Deals page sits in (board D3): the role in use, else
 * the first business role the account has. The page is the same for all.
 * A brand gets its own menu: the organiser's leads to My events, Orders and
 * Money, which a brand does not have and which refuse it.
 */
export function dealsShellFor(mode: AppMode, roles: readonly string[] | null | undefined): DealsShell {
  const list = roles ?? [];
  if (mode === "venue_provider" && list.includes("venue_provider")) return "venue";
  if (mode === "promoter" && list.includes("promoter")) return "promoter";
  if (mode === "creator" && list.includes("creator")) return "organiser";
  if (mode === "sponsor" && list.includes("sponsor")) return "brand";
  if (mode === "service_provider" && list.includes("service_provider")) return "provider";
  if (list.includes("creator")) return "organiser";
  if (list.includes("venue_provider")) return "venue";
  if (list.includes("promoter")) return "promoter";
  if (list.includes("sponsor")) return "brand";
  if (list.includes("service_provider")) return "provider";
  if (list.some((role) => role !== "participant")) return "organiser";
  return null;
}


function PlainShell({ children }: { children: ReactNode; phoneMenu?: boolean }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto max-w-3xl px-4 py-5 lg:py-8">{children}</main>
    </div>
  );
}

/**
 * Deals (Tim, point 91; boards B2B3 on a phone and D3 on a laptop): one page
 * for organiser, venue and promoter, at one address, opened from the top
 * bar, the Deals tab and every role's side menu.
 *
 *   /deals                   the status card and the threads
 *   /deals/:roomId           one deal room, with its offer at the top
 *   /deals/invite/:inviteId  an email invite to a venue not on Great yet
 */
export default function DealsPage() {
  const [isRoom, roomParams] = useRoute("/deals/:roomId");
  const [isInvite, inviteParams] = useRoute("/deals/invite/:inviteId");
  const { user, isAuthenticated, isLoading } = useAuth();
  const roles: string[] | null = isLoading ? null : ((user as any)?.roles ?? []);
  const { mode } = useAppMode(roles, user as any);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      const returnTo = window.location.pathname + window.location.search;
      window.location.href = `/login?returnTo=${encodeURIComponent(returnTo)}`;
    }
  }, [isLoading, isAuthenticated]);

  if (isLoading || !isAuthenticated) {
    return (
      <PlainShell>
        <Skeleton className="h-40 w-full" />
      </PlainShell>
    );
  }

  const shell = dealsShellFor(mode, roles);
  const Shell = shell === "venue" ? VenueShell : shell === "promoter" ? PromoterShell : shell === "brand" ? BrandShell : shell === "provider" ? ProviderShell : shell === "organiser" ? OrganiserShell : PlainShell;
  const content = isInvite && inviteParams?.inviteId
    ? <InviteThread inviteId={inviteParams.inviteId} />
    : isRoom && roomParams?.roomId
      ? <DealRoom roomId={roomParams.roomId} />
      : <DealsList shell={shell} />;

  return (
    <Shell phoneMenu={false}>
      <div className="mx-auto max-w-3xl" data-testid="deals-page">
        <PartnerToolingGate inline>{content}</PartnerToolingGate>
      </div>
    </Shell>
  );
}

const FIND_BUTTON: Record<Exclude<DealsShell, null>, { label: string; href: string }> = {
  organiser: { label: "Find a venue", href: "/match" },
  venue: { label: "Open events", href: "/venue-dashboard?tab=open-events" },
  promoter: { label: "Events to promote", href: "/promoter/experience-pool" },
  brand: { label: "Find a community", href: "/match" },
  provider: { label: "Find an organiser", href: "/match" },
};

function DealsList({ shell }: { shell: DealsShell }) {
  const search = useSearch();
  const [, navigate] = useLocation();
  const showEnded = new URLSearchParams(search).get("show") === "ended";
  const { data, isLoading, isError } = useQuery<DealsResponse>({
    queryKey: ["/api/deals"],
    refetchInterval: 30_000,
  });
  const groups = groupDealThreads(data?.threads ?? []);
  const active = [...groups.needsYou, ...groups.open];
  const find = shell ? FIND_BUTTON[shell] : null;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold leading-tight text-gray-900 dark:text-white">Deals</h1>
          <p className="text-sm text-gray-500">Deal rooms, offers and agreements in one list.</p>
        </div>
        {find && (
          <Button asChild variant="outline" size="sm" data-testid="deals-find">
            <Link href={find.href}>{find.label}</Link>
          </Button>
        )}
      </header>

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : isError ? (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="py-6 text-center text-sm text-red-900">
            Could not load your deals. Nothing is lost: reload and try again.
          </CardContent>
        </Card>
      ) : (
        <>
          <StatusCard
            threads={showEnded ? groups.ended : active}
            endedCount={groups.ended.length}
            showEnded={showEnded}
            onToggleEnded={() => navigate(showEnded ? "/deals" : "/deals?show=ended")}
          />

          {showEnded ? (
            <ThreadGroup title="Ended" threads={groups.ended} empty="No ended deals." />
          ) : active.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-sm text-gray-600">
                <Handshake className="mx-auto mb-3 h-8 w-8 text-gray-400" />
                <p className="font-medium text-gray-900">No open deals</p>
                <p className="mt-1">A deal room opens when you send or get an offer, or answer a collab idea.</p>
                <Button asChild variant="outline" className="mt-4">
                  <Link href="/match">Find a match</Link>
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              {groups.needsYou.length > 0 && <ThreadGroup title="Needs you today" threads={groups.needsYou} testId="deals-needs-you" />}
              {groups.open.length > 0 && <ThreadGroup title="Open deals" threads={groups.open} testId="deals-open" />}
            </>
          )}
        </>
      )}
    </div>
  );
}

function barColor(thread: DealThread): string {
  if (thread.phase === "live" || thread.phase === "agreed") return "text-emerald-700";
  if (thread.phase === "ended") return "text-gray-500";
  return thread.waitingOn === "me" ? "text-amber-700" : "text-gray-600";
}

/** One bar per deal, from start to end: Negotiating, Agreed, Live. No numbers. */
function StatusCard({
  threads,
  endedCount,
  showEnded,
  onToggleEnded,
}: {
  threads: DealThread[];
  endedCount: number;
  showEnded: boolean;
  onToggleEnded: () => void;
}) {
  return (
    <section className="rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="deals-status">
      <div className="flex items-center justify-between">
        <span className="text-xs font-extrabold uppercase tracking-wider text-gray-500">Status</span>
        <button
          type="button"
          onClick={onToggleEnded}
          className="text-xs font-bold text-primary hover:underline"
          data-testid="deals-ended-link"
        >
          {showEnded ? "Open deals" : endedCount > 0 ? `Ended (${endedCount})` : "Ended"}
        </button>
      </div>
      <div className="mt-3 flex justify-between text-[10.5px] font-extrabold uppercase tracking-wide text-gray-500">
        {DEAL_STEPS.map((step) => <span key={step}>{step}</span>)}
      </div>
      {threads.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">{showEnded ? "No ended deals." : "No open deals yet."}</p>
      ) : (
        <ul className="mt-2 space-y-3">
          {threads.map((thread) => {
            const filled = dealSteps(thread.phase);
            return (
              <li key={thread.id} data-testid={`deals-bar-${thread.id}`}>
                <Link href={thread.href} className="block">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-bold text-gray-900 dark:text-white">{thread.title}</span>
                    <span className={`whitespace-nowrap text-[11px] font-extrabold ${barColor(thread)}`}>{thread.barLabel}</span>
                  </div>
                  <div className="mt-1 flex gap-1" aria-label={`${thread.title}: ${thread.barLabel}`}>
                    {[1, 2, 3].map((step) => (
                      <span
                        key={step}
                        className={`h-1.5 flex-1 rounded-full ${step <= filled ? (thread.phase === "ended" ? "bg-gray-400" : "bg-primary") : "bg-gray-200 dark:bg-gray-700"}`}
                      />
                    ))}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function shortTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 24 * 3600 * 1000;
  if (date.getTime() >= startOfToday) return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.getTime() >= startOfToday - day) return "Yesterday";
  if (date.getTime() >= startOfToday - 6 * day) return date.toLocaleDateString("en-GB", { weekday: "short" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function labelStyle(thread: DealThread): string {
  if (thread.phase === "live" || thread.phase === "agreed") return "bg-emerald-50 text-emerald-800";
  if (thread.phase === "ended") return "bg-gray-100 text-gray-600";
  if (thread.waitingOn === "me") return "bg-amber-100 text-amber-900";
  return "bg-gray-100 text-gray-700";
}

function initials(name: string): string {
  const parts = name.replace(/[^A-Za-z0-9\u00C0-\u024F ]/g, " ").split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function ThreadGroup({ title, threads, empty, testId }: { title: string; threads: DealThread[]; empty?: string; testId?: string }) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <h2 className="mt-2 text-xs font-extrabold uppercase tracking-wider text-gray-500">{title}</h2>
      {threads.length === 0 && empty ? <p className="text-sm text-gray-500">{empty}</p> : null}
      {threads.map((thread) => (
        <Link
          key={thread.id}
          href={thread.href}
          className="block rounded-2xl border bg-white px-4 py-3 transition-colors hover:border-primary/40 dark:bg-gray-900"
          data-testid={`deal-thread-${thread.id}`}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-extrabold text-primary">
              {initials(thread.counterpartName)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[15px] font-extrabold text-gray-900 dark:text-white">{thread.title}</span>
                {thread.hasUnread && (
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-blue-600" aria-label="New" data-testid={`deal-thread-unread-${thread.id}`} />
                )}
              </div>
              <p className="truncate text-xs text-gray-500">{thread.counterpartName} · {thread.subjectLabel}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className={`whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px] font-extrabold ${labelStyle(thread)}`} data-testid={`deal-thread-label-${thread.id}`}>
                {thread.label}
              </span>
              <span className="text-[11px] text-gray-500">{shortTime(thread.lastActivityAt)}</span>
            </div>
          </div>
          {thread.preview && <p className="mt-2 line-clamp-2 text-[13px] leading-snug text-gray-600 dark:text-gray-300">{thread.preview}</p>}
        </Link>
      ))}
    </section>
  );
}

function InviteThread({ inviteId }: { inviteId: string }) {
  const { data: invites = [], isLoading } = useQuery<any[]>({ queryKey: ["/api/creator/venue-invites"] });
  const invite = invites.find((row: any) => row.id === inviteId);
  return (
    <>
      <Link href="/deals">
        <Button variant="ghost" size="sm" className="-ml-2 mb-4">
          <ArrowLeft className="mr-1 h-4 w-4" />
          All deals
        </Button>
      </Link>
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : invite ? (
        <SentVenueInviteCard invite={invite} />
      ) : (
        <Card>
          <CardContent className="py-8 text-center text-sm text-gray-600">
            This invite is no longer open. The venue answered it, or it was removed.
          </CardContent>
        </Card>
      )}
    </>
  );
}
