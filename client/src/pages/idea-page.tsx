import { useParams, useLocation, Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, Share2 } from "lucide-react";
import Navigation from "@/components/navigation";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { IdeaCardFace, PeopleIn, useIdeaJoin, type IdeaForCard } from "@/components/events/IdeaCard";
import { describeDateOption, type IdeaDateOption } from "@shared/ideaDates";
import { canHostEvents } from "@shared/partnerAccess";
import { isAdminUser } from "@/lib/authUtils";

type IdeaDetail = IdeaForCard & {
  id: string;
  description: string | null;
  joinCount: number;
  joinedByMe: boolean;
  mine: boolean;
  dateOptions: IdeaDateOption[];
  votes: Record<string, number>;
  myPicks: string[];
  chosenOptionId: string | null;
  people: Array<{ firstName: string; photoUrl: string | null }>;
  picksByPerson?: Array<{ firstName: string; pickedOptionIds: string[] }>;
  experienceDraftId?: string | null;
};

/**
 * One idea (Tim, 30 Nov). For people: what it is, the dates, who is in, and
 * I'm in (board SW3, as an idea). For its owner: who can do which date, the
 * best fit, pick the date, and turn it into an event (boards U8 and SW4).
 */
export default function IdeaPage() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { isAuthenticated, user } = useAuth();
  // A participant's idea stays free: no event builder, no Collab board (Tim, 30 Nov, points 5 and 6).
  const canHost = canHostEvents({ role: (user as any)?.role, isAdmin: isAdminUser(user) });
  const join = useIdeaJoin();
  const { data: idea, isLoading, error } = useQuery<IdeaDetail>({ queryKey: [`/api/ideas/${id}`], retry: false });

  const choose = useMutation({
    mutationFn: async (optionId: string | null) => (await apiRequest("POST", `/api/ideas/${id}/choose`, { optionId })).json(),
    onSuccess: (updated) => {
      queryClient.setQueryData([`/api/ideas/${id}`], updated);
      toast({ title: "Date picked", description: "Everyone who is in sees it on the idea." });
    },
    onError: (err: any) => toast({ title: "Not saved", description: err?.message || "Try again.", variant: "destructive" }),
  });

  const link = typeof window !== "undefined" ? `${window.location.origin}/ideas/${id}` : "";
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: idea?.title, url: link });
      else {
        await navigator.clipboard.writeText(link);
        toast({ title: "Link copied" });
      }
    } catch {
      /* closed the share sheet */
    }
  };

  const back = (
    <button type="button" onClick={() => (window.history.length > 1 ? window.history.back() : navigate("/experiences"))} className="flex items-center gap-1 text-sm font-semibold text-primary" data-testid="idea-page-back">
      <ArrowLeft className="h-4 w-4" /> Back
    </button>
  );

  if (isLoading || error || !idea) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
        <Navigation />
        <main className="mx-auto max-w-xl px-4 py-6">
          {back}
          <p className="mt-6 text-gray-600">{isLoading ? "Loading the idea…" : "This idea is not open any more."}</p>
        </main>
      </div>
    );
  }

  const ranked = [...idea.dateOptions].sort((a, b) => (idea.votes[b.id] ?? 0) - (idea.votes[a.id] ?? 0));
  const best = ranked[0] && (idea.votes[ranked[0].id] ?? 0) > 0 ? ranked[0] : null;
  const chosen = idea.dateOptions.find((option) => option.id === idea.chosenOptionId) ?? null;
  const target = idea.groupSizeMin || idea.groupSizeMax || null;
  const stillNeeded = target ? Math.max(0, target - idea.joinCount) : null;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto w-full max-w-xl px-4 pb-16 pt-4" data-testid="idea-page">
        {back}
        <p className="mt-3 text-sm font-semibold text-primary">{idea.mine ? "Your idea" : "Idea"}</p>

        <div className="mt-2">
          <IdeaCardFace
            // The description has its own section on this page.
            idea={{ ...idea, description: null }}
            footer={idea.mine ? (
              <span className="rounded-full bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-600">Your idea</span>
            ) : (
              <Button
                className="rounded-full"
                variant={idea.joinedByMe ? "outline" : "default"}
                onClick={() => join.start(idea, isAuthenticated)}
                disabled={join.pending}
                data-testid="idea-page-im-in"
              >
                {idea.joinedByMe ? (idea.dateOptions.length > 1 ? "Change my dates" : "You're in ✓") : "✓ I'm in"}
              </Button>
            )}
          />
        </div>

        {idea.description && (
          <section className="mt-6">
            <h2 className="text-xs font-bold uppercase tracking-widest text-gray-500">What it is</h2>
            <p className="mt-1 whitespace-pre-line text-gray-800 dark:text-gray-200">{idea.description}</p>
          </section>
        )}

        {chosen && (
          <p className="mt-6 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900" data-testid="idea-chosen-date">
            <Check className="mr-1 inline h-4 w-4" /> The date is <strong>{describeDateOption(chosen)}</strong>.
          </p>
        )}

        <section className="mt-6">
          <h2 className="text-xs font-bold uppercase tracking-widest text-gray-500">Who is in</h2>
          <div className="mt-2">
            <PeopleIn people={idea.people} />
          </div>
          {idea.mine && stillNeeded !== null && (
            <p className="mt-2 text-sm font-semibold text-gray-900 dark:text-white" data-testid="idea-progress-count">
              {idea.joinCount} of {target}{stillNeeded > 0 ? ` · ${stillNeeded} more to make it happen` : " · enough people are in"}
            </p>
          )}
        </section>

        {idea.dateOptions.length > 1 && (
          <section className="mt-6" data-testid="idea-dates">
            <h2 className="text-xs font-bold uppercase tracking-widest text-gray-500">{idea.mine ? "Which day?" : "Dates"}</h2>
            <ul className="mt-2 space-y-2">
              {ranked.map((option) => {
                const votes = idea.votes[option.id] ?? 0;
                const isBest = best?.id === option.id;
                const isChosen = idea.chosenOptionId === option.id;
                const who = idea.picksByPerson?.filter((person) => person.pickedOptionIds.includes(option.id)).map((person) => person.firstName) ?? [];
                return (
                  <li key={option.id} className={`rounded-2xl border bg-white px-4 py-3 dark:bg-gray-900 ${isChosen ? "border-emerald-500" : isBest ? "border-primary" : ""}`} data-testid={`idea-date-${option.id}`}>
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        {isBest && !chosen && <p className="text-[11px] font-bold uppercase tracking-wide text-primary">Best fit</p>}
                        <p className="font-semibold text-gray-950 dark:text-white">{describeDateOption(option)}</p>
                        {idea.mine && who.length > 0 && <p className="truncate text-xs text-gray-500">{who.join(", ")}</p>}
                        {!idea.mine && idea.myPicks.includes(option.id) && <p className="text-xs font-semibold text-primary">Works for you</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-sm text-gray-600">{votes} {votes === 1 ? "vote" : "votes"}</span>
                        {idea.mine && (
                          <Button
                            size="sm"
                            variant={isChosen ? "default" : "outline"}
                            className="rounded-full"
                            onClick={() => choose.mutate(isChosen ? null : option.id)}
                            disabled={choose.isPending}
                            data-testid={`idea-choose-${option.id}`}
                          >
                            {isChosen ? "Picked ✓" : "Pick"}
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {idea.mine && (
              <p className="mt-2 text-xs text-gray-500">The number is how many people picked it. Pick one and everyone who is in sees it.</p>
            )}
          </section>
        )}

        {idea.mine ? (
          <section className="mt-8 space-y-3">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {canHost
                ? "Share your link. When enough people are in, turn it into an event (the event builder opens with your idea filled in) or let a venue or host pick it up."
                : "Share your link. When enough people are in, pick the date and meet up. It stays free."}
            </p>
            {idea.experienceDraftId && canHost && (
              <Button className="h-12 w-full rounded-2xl text-base font-semibold" onClick={() => navigate(`/event-builder/${idea.experienceDraftId}`)} data-testid="idea-make-event">
                Turn it into an event
              </Button>
            )}
            <div className={`grid gap-3 ${canHost ? "grid-cols-2" : "grid-cols-1"}`}>
              {canHost && (
                <Button variant="outline" className="h-12 rounded-2xl" asChild>
                  <Link href="/match" data-testid="idea-find-host">Find a host or venue</Link>
                </Button>
              )}
              <Button variant="outline" className="h-12 rounded-2xl" onClick={share} data-testid="idea-share">
                <Share2 className="mr-1.5 h-4 w-4" /> Share
              </Button>
            </div>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(link); toast({ title: "Link copied" }); }} className="flex w-full items-center justify-between rounded-xl border bg-white px-4 py-3 text-left text-sm dark:bg-gray-900" data-testid="idea-copy-link">
              <span className="truncate text-gray-700 dark:text-gray-300">{link.replace(/^https?:\/\//, "")}</span>
              <Copy className="h-4 w-4 shrink-0 text-gray-400" />
            </button>
          </section>
        ) : (
          <section className="mt-8 space-y-3">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Free. Saying I'm in is not a booking: you tell the owner you'd come and which dates work. When enough people are in, the owner picks the date.
            </p>
            {idea.joinedByMe && (
              <button type="button" onClick={() => join.leave(idea.id)} className="text-sm font-medium text-gray-500 hover:text-gray-800" data-testid="idea-leave">
                I can't make it after all
              </button>
            )}
            <Button variant="outline" className="h-11 w-full rounded-2xl" onClick={share}>
              <Share2 className="mr-1.5 h-4 w-4" /> Share with a friend
            </Button>
          </section>
        )}
      </main>
      {join.dialog}
    </div>
  );
}
