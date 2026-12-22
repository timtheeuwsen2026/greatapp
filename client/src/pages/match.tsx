import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ExternalLink, Handshake, Lightbulb, Plus, X } from "lucide-react";
import Navigation from "@/components/navigation";
import PartnerToolingGate from "@/components/PartnerToolingGate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { OrganiserShell } from "@/components/dashboard/OrganiserShell";
import { VenueShell } from "@/components/dashboard/VenueShell";
import { PromoterShell } from "@/components/dashboard/PromoterShell";
import { BrandShell, ProviderShell } from "@/components/dashboard/BrandShell";
import { useSwipeCard } from "@/components/swipe/useSwipeCard";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useCity } from "@/hooks/useCity";
import { useAppMode } from "@/lib/appMode";
import { apiRequest, readableError } from "@/lib/queryClient";
import { dealsShellFor } from "@/pages/deals";
import { IDEA_FLOW_HREF } from "@/pages/create-experience";
import {
  MATCH_TYPE_LABEL,
  cardsForFilter,
  matchFilterOptions,
  matchRoleFor,
  progressLabel,
  starterIdeaHref,
  type MatchCard,
  type MatchCardsResponse,
  type MatchFilter,
} from "@shared/match";
import { ALL_CITIES } from "@shared/cities";

/**
 * Match (Tim, 14 Dec, "Match first"; points 79 and 79a): one stack of cards
 * for every kind of partner, for the role in use. Swipe right (or Match) and
 * the deal room opens with the chat, straight away. Swipe left (or Skip) and
 * the card does not come back. Tap a card for the detail.
 *
 * A short stack is filled with starter ideas; "Use this idea" opens the idea
 * flow with its words filled in.
 */
export default function MatchPage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const roles: string[] | null = isLoading ? null : ((user as any)?.roles ?? []);
  const { mode } = useAppMode(roles, user as any);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      window.location.href = `/login?returnTo=${encodeURIComponent("/match")}`;
    }
  }, [isLoading, isAuthenticated]);

  if (isLoading || !isAuthenticated) {
    return (
      <PlainShell>
        <Skeleton className="mx-auto h-[28rem] w-full max-w-md rounded-[26px]" />
      </PlainShell>
    );
  }

  const role = matchRoleFor(mode, roles);
  const shell = dealsShellFor(mode, roles);
  const Shell = shell === "venue" ? VenueShell : shell === "promoter" ? PromoterShell : shell === "brand" ? BrandShell : shell === "provider" ? ProviderShell : shell === "organiser" ? OrganiserShell : PlainShell;

  return (
    <Shell phoneMenu={false}>
      <div className="mx-auto max-w-xl" data-testid="match-page">
        {role ? (
          <PartnerToolingGate inline>
            <MatchStack role={role} />
          </PartnerToolingGate>
        ) : (
          <Card className="border-dashed">
            <CardContent className="py-8 text-center text-sm text-gray-600">
              <p className="font-semibold text-gray-900">Match is for organisers, venues, brands and promoters</p>
              <p className="mt-1">Switch to a business role in your profile menu to find partners here.</p>
              <Button asChild variant="outline" className="mt-4 rounded-full"><Link href="/plan">Go to My plans</Link></Button>
            </CardContent>
          </Card>
        )}
      </div>
    </Shell>
  );
}

function PlainShell({ children }: { children: ReactNode; phoneMenu?: boolean }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto max-w-3xl px-4 py-5 lg:py-8">{children}</main>
    </div>
  );
}

export function MatchStack({ role }: { role: string }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  // The city chosen in the top bar (point 124): each city has its own stack.
  const { city } = useCity();
  const place = city === ALL_CITIES ? "all cities" : city;
  const [filter, setFilter] = useState<MatchFilter>("all");
  const [detail, setDetail] = useState<MatchCard | null>(null);

  const { data, isLoading, isError, refetch } = useQuery<MatchCardsResponse>({
    queryKey: ["/api/match/cards", { role, city }],
    staleTime: 0,
  });

  const filters = matchFilterOptions(data?.types ?? []);
  const cards = useMemo(() => cardsForFilter(data, filter), [data, filter]);

  const match = useMutation({
    mutationFn: async (card: MatchCard) =>
      (await apiRequest("POST", "/api/match", { type: card.type, id: card.id, role })).json() as Promise<{ roomId: string; requested: boolean }>,
  });

  /** Swipe right: a match opens the deal room; a starter idea opens the idea flow. */
  const onMatch = async (card: MatchCard): Promise<boolean> => {
    if (card.type === "starter") {
      navigate(starterIdeaHref(card));
      return true;
    }
    try {
      const result = await match.mutateAsync(card);
      navigate(`/deals/${result.roomId}`);
      return true;
    } catch (error) {
      toast({ title: "Could not match", description: readableError(error), variant: "destructive" });
      return false;
    }
  };

  /** Swipe left: the card does not come back. Saved in the background. */
  const onSkip = (card: MatchCard) => {
    apiRequest("POST", "/api/match/skip", { type: card.type, id: card.id }).catch(() => undefined);
  };

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold leading-tight text-gray-900 dark:text-white">Match</h1>
          <p className="text-sm text-gray-500" data-testid="match-city">Partners in {place}. Swipe right to match: the deal room opens straight away.</p>
        </div>
        <Button asChild variant="outline" size="sm" className="shrink-0 rounded-full" data-testid="match-post-idea">
          <Link href={IDEA_FLOW_HREF}><Plus className="mr-1 h-4 w-4" />Collab idea</Link>
        </Button>
      </header>

      {filters.length > 2 && (
        <nav className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" aria-label="Card types" data-testid="match-filters">
          {filters.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setFilter(option.id)}
              aria-pressed={filter === option.id}
              className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold transition ${
                filter === option.id ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900" : "bg-white text-gray-600 ring-1 ring-gray-200 hover:text-gray-900 dark:bg-gray-900 dark:text-gray-300 dark:ring-gray-800"
              }`}
              data-testid={`match-filter-${option.id}`}
            >
              {option.label}
            </button>
          ))}
        </nav>
      )}

      {isLoading ? (
        <Skeleton className="mx-auto h-[28rem] w-full max-w-md rounded-[26px]" />
      ) : isError ? (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="py-6 text-center text-sm text-red-900">
            Could not load Match. <button type="button" className="font-semibold underline" onClick={() => refetch()}>Try again</button>
          </CardContent>
        </Card>
      ) : (
        <MatchDeck
          cards={cards}
          place={place}
          onMatch={onMatch}
          onSkip={onSkip}
          onOpen={setDetail}
          busy={match.isPending}
        />
      )}

      <MatchDetail
        card={detail}
        onClose={() => setDetail(null)}
        onMatch={async (card) => {
          setDetail(null);
          await onMatch(card);
        }}
      />
    </div>
  );
}

function MatchDeck({
  cards,
  place,
  onMatch,
  onSkip,
  onOpen,
  busy,
}: {
  cards: MatchCard[];
  /** "Barcelona", or "all cities". */
  place: string;
  onMatch: (card: MatchCard) => Promise<boolean>;
  onSkip: (card: MatchCard) => void;
  onOpen: (card: MatchCard) => void;
  busy: boolean;
}) {
  const [index, setIndex] = useState(0);
  const current = cards[index];
  const next = cards[index + 1];

  const swipe = useSwipeCard({
    active: !!current && !busy,
    onDecide: async (direction) => {
      if (!current) return false;
      if (direction === "left") {
        onSkip(current);
        return true;
      }
      return onMatch(current);
    },
    onDone: () => setIndex((value) => value + 1),
    onTap: () => {
      if (current) onOpen(current);
    },
  });

  // A new filter starts the stack again.
  const key = cards.map((card) => card.key).join(",");
  useEffect(() => {
    setIndex(0);
    swipe.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!current) {
    return (
      <div className="rounded-3xl border border-dashed bg-white p-8 text-center dark:bg-gray-900" data-testid="match-done">
        <p className="font-semibold text-gray-900 dark:text-white">{cards.length ? `That's everyone in ${place} for now` : `No cards in ${place} yet`}</p>
        <p className="mt-1 text-sm text-gray-500">New partners show up here as they join. Post a collab idea and they can find you too.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button asChild className="rounded-full"><Link href={IDEA_FLOW_HREF}><Lightbulb className="mr-1.5 h-4 w-4" />Post a collab idea</Link></Button>
          <Button asChild variant="outline" className="rounded-full"><Link href="/deals">Open Deals</Link></Button>
        </div>
      </div>
    );
  }

  const starter = current.type === "starter";
  return (
    <div data-testid="match-deck">
      <div className="relative mx-auto h-[calc(100dvh-17rem)] min-h-[26rem] max-h-[38rem] w-full max-w-md select-none">
        {next && (
          <div className="absolute inset-0 translate-y-2 scale-[0.96] opacity-60" aria-hidden="true">
            <MatchCardFace card={next} />
          </div>
        )}
        <div
          className="absolute inset-0 cursor-pointer touch-pan-y rounded-[26px] outline-none focus-visible:ring-4 focus-visible:ring-primary/50"
          role="button"
          tabIndex={0}
          aria-label={`${current.title}. Open the detail.`}
          style={swipe.style}
          {...swipe.handlers}
          data-testid={`match-card-${current.key}`}
        >
          <MatchCardFace card={current}>
            <div className="mt-1 flex gap-2.5">
              <button
                type="button"
                onClick={() => void swipe.decide("left")}
                className="flex h-[50px] flex-1 items-center justify-center gap-1.5 rounded-full bg-white/20 text-[15px] font-bold text-white backdrop-blur-sm hover:bg-white/30"
                data-testid="match-skip"
              >
                <X className="h-4 w-4" aria-hidden="true" /> Skip
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void swipe.decide("right")}
                className="flex h-[50px] flex-[1.2] items-center justify-center gap-1.5 rounded-full bg-white text-base font-extrabold text-gray-950 hover:bg-white/90 disabled:opacity-70"
                data-testid="match-yes"
              >
                {starter ? <Lightbulb className="h-4 w-4" aria-hidden="true" /> : <Handshake className="h-4 w-4" aria-hidden="true" />}
                {starter ? "Use this idea" : busy ? "Opening…" : "Match"}
              </button>
            </div>
          </MatchCardFace>
          {swipe.hint && (
            <span
              className={`absolute top-16 rounded-xl border-4 bg-white/80 px-3 py-1 text-xl font-black uppercase ${
                swipe.hint === "yes" ? "left-6 rotate-[-12deg] border-emerald-500 text-emerald-600" : "right-6 rotate-[12deg] border-gray-400 text-gray-500"
              }`}
              aria-hidden="true"
            >
              {swipe.hint === "yes" ? (starter ? "Use it" : "Match") : "Skip"}
            </span>
          )}
        </div>
      </div>
      <p className="mt-2 text-center text-xs text-gray-500" aria-live="polite">{index + 1} of {cards.length}</p>
    </div>
  );
}

const BACKDROP: Record<string, string> = {
  venue: "bg-gradient-to-br from-amber-500 to-rose-600",
  community: "bg-gradient-to-br from-emerald-500 to-teal-700",
  brand: "bg-gradient-to-br from-fuchsia-500 to-purple-700",
  promoter: "bg-gradient-to-br from-sky-500 to-indigo-700",
  event: "bg-gradient-to-br from-orange-500 to-red-600",
  collab_idea: "bg-gradient-to-br from-indigo-500 to-violet-700",
  starter: "bg-gradient-to-br from-slate-600 to-slate-900",
};

function Pill({ children, className = "", testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <span className={`rounded-xl px-2.5 py-1 text-xs font-extrabold text-white ${className}`} data-testid={testId}>
      {children}
    </span>
  );
}

/** One card: what it is, the name, their line, and for a venue its terms and open slots. */
export function MatchCardFace({ card, children }: { card: MatchCard; children?: ReactNode }) {
  const progress = progressLabel(card.progress);
  return (
    <div className={`relative flex h-full flex-col overflow-hidden rounded-[26px] text-white shadow-xl ${BACKDROP[card.type] ?? BACKDROP.starter}`}>
      {card.photoUrl && <img src={card.photoUrl} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />}
      <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/20 to-black/85" aria-hidden="true" />
      <div className="relative flex h-full flex-col gap-2 p-[18px]">
        <div className="flex flex-wrap gap-1.5">
          <Pill className="bg-primary" testId="match-card-type">{MATCH_TYPE_LABEL[card.type]}</Pill>
          {progress && <Pill className="bg-black/30" testId="match-card-progress">{progress}</Pill>}
          {card.askMeFirst && <Pill className="bg-black/30">Approves each collab first</Pill>}
        </div>
        <div className="flex-1" />
        <h3 className="line-clamp-2 text-[28px] font-extrabold leading-[1.05] sm:text-3xl">{card.title}</h3>
        {card.kicker && <p className="text-sm text-white/90">{card.kicker}</p>}
        {card.about && <p className="line-clamp-2 text-sm text-white/85">{card.about}</p>}
        {card.terms.length > 0 && (
          <div className="rounded-2xl bg-black/35 px-3 py-2 backdrop-blur-sm" data-testid="match-card-terms">
            <p className="text-[11px] font-bold uppercase tracking-wide text-white/70">{card.type === "venue" ? "Usual terms" : "Offers"}</p>
            <ul className="mt-0.5 space-y-0.5 text-sm font-semibold">
              {card.terms.slice(0, 3).map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
        )}
        {card.slots.length > 0 && (
          <div className="text-xs text-white/90" data-testid="match-card-slots">
            <span className="font-bold">Open slots: </span>{card.slots.slice(0, 2).join(" · ")}
          </div>
        )}
        {card.tags.length > 0 && !card.terms.length && (
          <div className="flex flex-wrap gap-1.5">
            {card.tags.slice(0, 3).map((tag) => <Pill key={tag} className="bg-white/20">{tag}</Pill>)}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function MatchDetail({ card, onClose, onMatch }: { card: MatchCard | null; onClose: () => void; onMatch: (card: MatchCard) => Promise<void> }) {
  const starter = card?.type === "starter";
  return (
    <Dialog open={!!card} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-testid="match-detail">
        {card && (
          <>
            <DialogHeader>
              <DialogTitle>{card.title}</DialogTitle>
              <DialogDescription>{card.kicker}</DialogDescription>
            </DialogHeader>
            {card.photoUrl && <img src={card.photoUrl} alt="" className="h-40 w-full rounded-xl object-cover" />}
            {card.about && <p className="text-sm text-gray-700 dark:text-gray-300">{card.about}</p>}
            {progressLabel(card.progress) && <p className="text-sm font-semibold">{progressLabel(card.progress)}</p>}
            {card.terms.length > 0 && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{card.type === "venue" ? "Usual terms" : "Offers"}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{card.terms.map((line) => <li key={line}>{line}</li>)}</ul>
                {card.type === "venue" && <p className="mt-1 text-xs text-gray-500">These arrive as the first card in the chat; you can change them per collab there.</p>}
              </section>
            )}
            {card.slots.length > 0 && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Open slots</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{card.slots.map((line) => <li key={line}>{line}</li>)}</ul>
              </section>
            )}
            {card.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {card.tags.map((tag) => <span key={tag} className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">{tag}</span>)}
              </div>
            )}
            {card.askMeFirst && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {card.title} approves each collab first: your match is a request until they accept it. The chat opens straight away.
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button className="flex-1 rounded-full" onClick={() => void onMatch(card)} data-testid="match-detail-yes">
                {starter ? <><Lightbulb className="mr-1.5 h-4 w-4" />Use this idea</> : <><Handshake className="mr-1.5 h-4 w-4" />Match</>}
              </Button>
              {card.href && (
                <Button asChild variant="outline" className="rounded-full">
                  <Link href={card.href}><ExternalLink className="mr-1.5 h-4 w-4" />See the page</Link>
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
