import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Navigation from "@/components/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { apiRequest } from "@/lib/queryClient";
import PostCollabIdeaModal from "@/components/PostCollabIdeaModal";
import CollabIdeaDetailDialog from "@/components/CollabIdeaDetailDialog";
import { IDEA_FLOW_HREF } from "@/pages/create-experience";
import CollabListingCard, { type CollabListing } from "@/components/CollabListingCard";
import PartnerToolingGate from "@/components/PartnerToolingGate";
import CollabBoardCards from "@/components/CollabBoardCards";
import { useAuth } from "@/hooks/useAuth";
import { isAdminUser } from "@/lib/authUtils";
import { canHostEvents } from "@shared/partnerAccess";
import { Handshake, Plus, Sparkles, History } from "lucide-react";

type Opportunity = CollabListing & { posterId?: string; status?: string; canManage?: boolean };

/**
 * Collab Opportunities — one place to see what is open, across every role.
 *
 * The mechanisms underneath already worked. What was missing was distribution:
 * Open Events only ever reached venues, the Experience Pool only reached
 * promoters, and nothing reached the person who simply knows somebody. Putting
 * them in one feed is what lets a promoter spot a "seeking venue" post and
 * forward it to a venue owner they know.
 *
 * Two tabs, kept apart on purpose. **Posted** is what somebody actually posted:
 * explicit, usually time-bound, with a person waiting on an answer. **Suggested
 * for You** is the organic layer — standing preferences matched against live
 * listings, with nothing posted at either end. Merged into one feed the second
 * buries the first: an idea that needs a venue by Friday should not have to
 * compete with twenty "might also fit" rows. Kept apart, the suggestions tab is
 * a reason to open the page on a quiet day, which the posted feed alone is not.
 *
 * Within Posted, the two groups stay visually distinct. A fully-formed listing
 * has a date, a counterparty and a concrete action. A rough idea has none of
 * those — only a conversation to start — and dressing the two the same would
 * promise more than the second one can deliver.
 */
/** My open postings, Open events and Flash deals, for the roles that have them (point 91). */
export function collabBoardLinks(roles: readonly string[]): Array<{ label: string; href: string }> {
  if (roles.includes("venue_provider") && !roles.includes("creator")) {
    return [
      { label: "My open postings", href: "/venue-dashboard?tab=my-postings" },
      { label: "Open events", href: "/venue-dashboard?tab=open-events" },
      { label: "Flash deals", href: "/venue-dashboard?tab=flash-deals" },
    ];
  }
  const links: Array<{ label: string; href: string }> = [];
  if (roles.includes("creator")) {
    links.push(
      { label: "My open postings", href: "/creator-dashboard?tab=my-postings" },
      { label: "Flash deals", href: "/creator-dashboard?tab=flash-deals" },
    );
  }
  if (roles.includes("venue_provider")) {
    links.push(
      { label: "Open events for your venue", href: "/venue-dashboard?tab=open-events" },
      { label: "Your venue's flash deals", href: "/venue-dashboard?tab=flash-deals" },
    );
  }
  return links;
}

export default function CollabOpportunities() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [postOpen, setPostOpen] = useState(false);
  const [editingIdea, setEditingIdea] = useState<any | null>(null);
  const [openIdeaId, setOpenIdeaId] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  // The Collab board is for organisers, venues, brands and communities (Tim,
  // 2 Dec). A participant posts ideas and joins them from Events instead.
  const isParticipant = !authLoading && !!user && !canHostEvents({ role: user.role, isAdmin: isAdminUser(user) });
  // Your own postings, open events and flash deals moved here from Deals
  // (Tim, point 91): one row of links to where they are kept.
  const ownLinks = collabBoardLinks((user as any)?.roles ?? []);

  useEffect(() => {
    if (!isParticipant) return;
    toast({
      title: "The Collab board is for hosts",
      description: "It's where organisers, venues and brands find each other. Your ideas and the ones you're in are in My plans.",
    });
    navigate("/plan", { replace: true });
  }, [isParticipant, navigate, toast]);

  const { data, isLoading, isError, refetch, isRefetching } = useQuery<{
    ready: Opportunity[];
    forming: Opportunity[];
    pastIdeas: Opportunity[];
  }>({
    queryKey: ["/api/collab/opportunities"],
  });

  const suggestionsQuery = useQuery<{
    suggestions: Opportunity[];
    needsProfile: boolean;
    role: string;
  }>({
    queryKey: ["/api/collab/suggestions"],
  });

  const registerInterest = useMutation({
    mutationFn: async (ideaId: string) => {
      const res = await apiRequest("POST", `/api/collab/ideas/${ideaId}/interest`, {});
      return res.json();
    },
    onSuccess: (result: any) => {
      toast({
        title: "Interest sent",
        description: result?.message || "This opens a conversation — nothing is booked.",
        // The interest opens a deal room. Without a way straight into it, the
        // next thing either side does is look for each other off-platform.
        action: result?.dealRoomId ? (
          <ToastAction
            altText="Open the deal room"
            onClick={() => navigate(`/deals/${result.dealRoomId}`)}
          >
            Open deal room
          </ToastAction>
        ) : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/opportunities"] });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/suggestions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/deal-rooms"] });
    },
    onError: (error: any) => {
      toast({
        title: "Could not send that",
        description: error?.message || "Please try again.",
        variant: "destructive",
      });
    },
  });

  const ready = data?.ready ?? [];
  const forming = data?.forming ?? [];
  const pastIdeas = data?.pastIdeas ?? [];
  const suggestions = suggestionsQuery.data?.suggestions ?? [];

  /** Owners and administrators can maintain postings. Server verifies both. */
  const isMine = (item: Opportunity) => item.canManage || (!!user?.id && item.posterId === user.id);

  const deleteIdea = useMutation({
    mutationFn: async (ideaId: string) => {
      const res = await apiRequest("DELETE", `/api/collab/ideas/${ideaId}`, {});
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Posting deleted", description: "It is off the board." });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/opportunities"] });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/ideas/mine"] });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/opportunities/summary"] });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/ideas/open-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/collab/suggestions"] });
    },
    onError: (error: any) => {
      toast({
        title: "Could not delete that",
        description: error?.message || "Please try again.",
        variant: "destructive",
      });
    },
  });

  /**
   * One builder for ideas (Tim, 27 Nov, point 1): a posting made in the idea
   * flow opens there again. Only a posting made before it (no event draft
   * behind it) still opens the old form, so it can be edited at all.
   */
  const editIdea = async (idea: any) => {
    if (idea?.experienceDraftId) {
      // Publishing the event removes its draft; the posting is then edited
      // on its own, like one made before the idea flow.
      const draftStillThere = await apiRequest("GET", `/api/experience-drafts/${idea.experienceDraftId}`)
        .then(() => true)
        .catch(() => false);
      if (draftStillThere) {
        navigate(`${IDEA_FLOW_HREF}&draft=${encodeURIComponent(idea.experienceDraftId)}`);
        return;
      }
    }
    setEditingIdea(idea);
    setPostOpen(true);
  };

  /** Load the full posting before opening the edit form, so nothing is lost. */
  const openEditor = async (ideaId: string) => {
    try {
      const res = await apiRequest("GET", `/api/collab/ideas/${ideaId}`);
      await editIdea(await res.json());
    } catch (error: any) {
      toast({
        title: "Could not open that posting",
        description: error?.message || "Please try again.",
        variant: "destructive",
      });
    }
  };

  if (isParticipant) return null;

  return (
    <div className="min-h-screen bg-gray-50">
      <Navigation />

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 flex items-center gap-2">
              <Handshake className="h-7 w-7 text-indigo-600" />
              Collab Opportunities
            </h1>
            <p className="text-gray-600 mt-1">
              Open events looking for a space, venues with a free date, and ideas
              still taking shape.
            </p>
          </div>
          {/* The idea flow replaces the old Collab builder (27 Nov, point 1). */}
          <Button
            onClick={() => navigate(IDEA_FLOW_HREF)}
            data-testid="button-post-collab-idea"
          >
            <Plus className="h-4 w-4 mr-2" />
            Post an idea
          </Button>
        </div>

        {ownLinks.length > 0 && (
          <nav className="mb-6 flex flex-wrap gap-2" aria-label="Yours on the Collab board" data-testid="collab-own-links">
            {ownLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-full border bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:border-indigo-300 hover:text-indigo-700"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        )}

        {/* The whole feed is deal machinery, so it waits on an approved partner
            account the same way the Partners tab does. */}
        <PartnerToolingGate>
          <Tabs defaultValue="posted">
            <TabsList className="mb-6 h-auto w-full flex-wrap justify-start sm:w-auto">
              <TabsTrigger value="posted" data-testid="tab-collab-posted">
                Posted
                {ready.length + forming.length > 0 && (
                  <Badge variant="secondary" className="ml-2">
                    {ready.length + forming.length}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="suggested" data-testid="tab-collab-suggested">
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                Suggested for You
                {suggestions.length > 0 && (
                  <Badge variant="secondary" className="ml-2">{suggestions.length}</Badge>
                )}
              </TabsTrigger>
              {/* Board ST3: communities and places as cards, one-tap request. */}
              <TabsTrigger value="cards" data-testid="tab-collab-cards">
                Places and communities
              </TabsTrigger>
            </TabsList>

            {/* ── Posted: somebody is waiting on an answer ─────────────── */}
            <TabsContent value="posted">
              {isLoading ? (
                <p className="text-gray-500">Loading opportunities…</p>
              ) : isError ? (
                <Card className="border-red-200 bg-red-50">
                  <CardContent className="py-8 text-center">
                    <p className="font-medium text-red-900">Couldn't load opportunities</p>
                    <p className="mt-1 text-sm text-red-800">
                      Nothing has gone missing — we just couldn't reach the feed. Try again.
                    </p>
                    <Button
                      variant="outline"
                      className="mt-4"
                      disabled={isRefetching}
                      onClick={() => refetch()}
                      data-testid="button-retry-collab"
                    >
                      {isRefetching ? "Retrying…" : "Try again"}
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <>
                  {/* Collab ideas first. They are what this page is for — real
                      people asking for a partner — and sat underneath a row of
                      events and venue dates where nobody could see them. */}
                  <section className="mb-10">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">
                      Collab ideas — people looking for partners right now
                    </h2>

                    {forming.length === 0 ? (
                      <Card className="border-dashed">
                        <CardContent className="py-8 text-center text-gray-500 text-sm">
                          No open ideas yet. Post one and anyone who fits gets told about it.
                        </CardContent>
                      </Card>
                    ) : (
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {forming.map((item) => (
                          <CollabListingCard
                            key={item.id}
                            listing={
                              isMine(item)
                                ? { ...item, actionLabel: "Open" }
                                : item
                            }
                            actionDisabled={registerInterest.isPending}
                            /* Your own posting has nothing to express interest
                               in — opening it is the action. */
                            onAction={
                              isMine(item)
                                ? () => setOpenIdeaId(item.id)
                                : () => registerInterest.mutate(item.id)
                            }
                            onOpen={() => setOpenIdeaId(item.id)}
                            onEdit={isMine(item) ? () => openEditor(item.id) : undefined}
                            onDelete={isMine(item) ? () => deleteIdea.mutate(item.id) : undefined}
                            testId={`collab-forming-${item.id}`}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="mb-10">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">
                      Ready to act on — from open events, flash deals and the experience pool
                    </h2>

                    {ready.length === 0 ? (
                      <Card>
                        <CardContent className="py-8 text-center text-gray-500 text-sm">
                          Nothing open right now. New postings appear here as they are made.
                        </CardContent>
                      </Card>
                    ) : (
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {ready.map((item) => (
                          <CollabListingCard
                            key={`${item.kind}-${item.id}`}
                            listing={item}
                            testId={`collab-ready-${item.id}`}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Past ideas, out of the live list entirely and collapsed by
                      default. They were sitting at the top mixed in with open
                      ones, which is how an August weekend ended up competing
                      with something that needed a venue by Friday. Kept rather
                      than hidden: a poster wants to find what they wrote. */}
                  {pastIdeas.length > 0 && (
                    <section className="mt-10">
                      <button
                        type="button"
                        onClick={() => setShowPast((current) => !current)}
                        className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                        data-testid="button-toggle-past-ideas"
                      >
                        <History className="h-3.5 w-3.5" />
                        Past ideas ({pastIdeas.length})
                        <span className="font-normal normal-case tracking-normal">
                          {showPast ? "hide" : "show"}
                        </span>
                      </button>

                      {showPast && (
                        <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                          {pastIdeas.map((item) => (
                            <CollabListingCard
                              key={`past-${item.id}`}
                              listing={item}
                              muted
                              onAction={() => setOpenIdeaId(item.id)}
                              onOpen={() => setOpenIdeaId(item.id)}
                              onEdit={isMine(item) ? () => openEditor(item.id) : undefined}
                              onDelete={isMine(item) ? () => deleteIdea.mutate(item.id) : undefined}
                              testId={`collab-past-${item.id}`}
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  <p className="text-xs text-gray-500 mt-6">
                    "I'm interested" opens a conversation, not a booking. Once terms are
                    agreed it becomes a normal event and moves to Partners → Active Deals.
                  </p>
                </>
              )}
            </TabsContent>

            {/* ── Suggested: nobody posted these ───────────────────────── */}
            <TabsContent value="suggested">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">
                Nobody posted these — they match what you usually look for
              </h2>

              {suggestionsQuery.isLoading ? (
                <p className="text-gray-500">Finding matches…</p>
              ) : suggestionsQuery.isError ? (
                <Card className="border-red-200 bg-red-50">
                  <CardContent className="py-8 text-center">
                    <p className="font-medium text-red-900">Couldn't work out your matches</p>
                    <p className="mt-1 text-sm text-red-800">
                      This isn't "no matches" — we couldn't reach the matcher at all.
                    </p>
                    <Button
                      variant="outline"
                      className="mt-4"
                      onClick={() => suggestionsQuery.refetch()}
                      data-testid="button-retry-suggestions"
                    >
                      Try again
                    </Button>
                  </CardContent>
                </Card>
              ) : suggestionsQuery.data?.needsProfile ? (
                <Card className="border-dashed">
                  <CardContent className="py-8 text-center text-sm text-gray-600">
                    <p className="font-medium text-gray-900">We don't know what you're looking for yet</p>
                    <p className="mt-1">
                      Matches here come from your own profile — where you are, what you
                      run or what kind of space you have. Fill that in and this fills up.
                    </p>
                  </CardContent>
                </Card>
              ) : suggestions.length === 0 ? (
                <Card className="border-dashed">
                  <CardContent className="py-8 text-center text-sm text-gray-500">
                    Nothing fits right now. Suggestions appear as new listings are posted —
                    there's nothing to answer here, so there's no hurry.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {suggestions.map((item) => (
                    <CollabListingCard
                      key={`${item.kind}-${item.id}`}
                      listing={item}
                      actionDisabled={item.kind === "collab_idea" && registerInterest.isPending}
                      onAction={
                        item.kind === "collab_idea"
                          ? () => registerInterest.mutate(item.id)
                          : undefined
                      }
                      onOpen={item.kind === "collab_idea" ? () => setOpenIdeaId(item.id) : undefined}
                      testId={`collab-suggested-${item.id}`}
                    />
                  ))}
                </div>
              )}

              <p className="text-xs text-gray-500 mt-6">
                These are suggestions, not requests — nobody is waiting on an answer.
                Anything with someone waiting is under Posted.
              </p>
            </TabsContent>

            <TabsContent value="cards">
              <CollabBoardCards />
            </TabsContent>
          </Tabs>
        </PartnerToolingGate>
      </div>

      <PostCollabIdeaModal
        open={postOpen}
        onOpenChange={(next) => {
          setPostOpen(next);
          // Closing the form drops the posting being edited, so the next
          // "Post a Collab Idea" opens blank rather than on somebody's edit.
          if (!next) setEditingIdea(null);
        }}
        editing={editingIdea}
      />

      <CollabIdeaDetailDialog
        ideaId={openIdeaId}
        open={!!openIdeaId}
        onOpenChange={(next) => { if (!next) setOpenIdeaId(null); }}
        onEdit={(idea) => { void editIdea(idea); }}
      />
    </div>
  );
}
