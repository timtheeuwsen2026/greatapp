import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { MapPin, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import { useCity } from "@/hooks/useCity";
import { apiRequest, readableError } from "@/lib/queryClient";
import { ALL_CITIES } from "@shared/cities";
import { dealRoomRequestBody, requestMessage, type CommunityCard, type PlaceCard } from "@shared/collabBoardCards";
import { describeDateOption, type IdeaDateOption } from "@shared/ideaDates";
import { STARTER_LABEL } from "@shared/starterIdeas";

/**
 * Collab board as cards (Tim, point 9; board ST3).
 *
 * Venues see communities as cards, communities see places as cards, like
 * events on /experiences. One tap opens one pre-filled request: the other
 * side's offer is the starting point, the profiles fill in the rest, no
 * application form. The request opens a deal room, where every collab
 * conversation already lives.
 *
 * Under it, starter ideas with no host yet (board ST2): a venue or community
 * can take one as host from here.
 */

type BoardCards = {
  side: "venue" | "community" | "both" | "none";
  me: { communityName: string | null; venues: Array<{ id: string; name: string; userId: string }> };
  communities: CommunityCard[];
  places: PlaceCard[];
};

type StarterIdea = {
  id: string;
  title: string;
  description: string | null;
  city: string | null;
  hostUserId: string | null;
  dateOptions: IdeaDateOption[];
  votes: Array<{ optionId: string; count: number }>;
  joinCount: number;
  starter: { needs: string | null };
};

type Target = { kind: "place"; card: PlaceCard } | { kind: "community"; card: CommunityCard };

function Avatar({ initials, photoUrl }: { initials: string; photoUrl: string | null }) {
  return photoUrl ? (
    <img src={photoUrl} alt="" className="h-11 w-11 flex-none rounded-full object-cover" loading="lazy" />
  ) : (
    <span className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-indigo-100 text-sm font-semibold text-indigo-700">
      {initials}
    </span>
  );
}

export default function CollabBoardCards() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const { city } = useCity();
  const cityParam = city && city !== ALL_CITIES ? city : null;
  const cityQuery = cityParam ? { city: cityParam } : {};

  const { data, isLoading, isError, refetch } = useQuery<BoardCards>({
    queryKey: ["/api/collab/board-cards", cityQuery],
  });
  const starters = useQuery<StarterIdea[]>({ queryKey: ["/api/starter-ideas", cityQuery] });

  const defaultView = data?.side === "venue" ? "communities" : "places";
  const [chosenView, setView] = useState<"places" | "communities" | null>(null);
  const view = chosenView ?? defaultView;

  const [target, setTarget] = useState<Target | null>(null);
  const [message, setMessage] = useState("");
  const [moment, setMoment] = useState("");
  const [venueId, setVenueId] = useState<string>("");

  const myVenues = data?.me.venues ?? [];
  const myVenue = useMemo(() => myVenues.find((venue) => venue.id === venueId) ?? myVenues[0] ?? null, [myVenues, venueId]);

  const open = (next: Target) => {
    setTarget(next);
    setMoment("");
    setVenueId(myVenues[0]?.id ?? "");
    setMessage(
      next.kind === "place"
        ? requestMessage({ to: next.card.name, fromName: data?.me.communityName ?? null, direction: "community_to_place" })
        : requestMessage({ to: next.card.name, fromName: myVenues[0]?.name ?? null, direction: "place_to_community" }),
    );
  };

  const send = useMutation({
    mutationFn: async () => {
      if (!target) throw new Error("Pick a card first");
      const text = moment.trim() ? `${message.trim()}\n\nWhen: ${moment.trim()}` : message;
      const body = target.kind === "place"
        ? dealRoomRequestBody({
          place: { venueId: target.card.venueId, name: target.card.name, userId: target.card.userId },
          community: { name: data?.me.communityName || "Your community", userId: "" },
          direction: "community_to_place",
          message: text,
        })
        : (() => {
          if (!myVenue) throw new Error("Add your place first, then offer it");
          return dealRoomRequestBody({
            place: { venueId: myVenue.id, name: myVenue.name, userId: myVenue.userId },
            community: { name: target.card.name, userId: target.card.userId },
            direction: "place_to_community",
            message: text,
          });
        })();
      const res = await apiRequest("POST", "/api/deal-rooms", body);
      return res.json();
    },
    onSuccess: (room: any) => {
      setTarget(null);
      queryClient.invalidateQueries({ queryKey: ["/api/deal-rooms"] });
      toast({
        title: "Request sent",
        description: "It is in a deal room, where you can talk it through.",
        action: room?.id ? (
          <ToastAction altText="Open the deal room" onClick={() => navigate(`/deal-rooms/${room.id}`)}>
            Open
          </ToastAction>
        ) : undefined,
      });
    },
    onError: (error) => toast({ title: "Could not send the request", description: readableError(error, "Please try again."), variant: "destructive" }),
  });

  const takeHost = useMutation({
    mutationFn: async (id: string) => (await apiRequest("POST", `/api/ideas/${id}/host`, {})).json(),
    onSuccess: (idea: any) => {
      toast({ title: "You are the host", description: `${idea?.title ?? "The idea"} is yours now. Pick the moment with the most people in.` });
      queryClient.invalidateQueries({ queryKey: ["/api/starter-ideas"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ideas/open"] });
    },
    onError: (error) => {
      toast({ title: "Could not take it", description: readableError(error, "Please try again."), variant: "destructive" });
      queryClient.invalidateQueries({ queryKey: ["/api/starter-ideas"] });
    },
  });

  const openStarters = (starters.data ?? []).filter((idea) => !idea.hostUserId);

  return (
    <div className="space-y-8" data-testid="collab-board-cards">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex w-full rounded-full bg-gray-100 p-1 sm:w-auto" role="tablist">
          {(["places", "communities"] as const).map((entry) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={view === entry}
              onClick={() => setView(entry)}
              className={`flex-1 rounded-full px-4 py-2 text-sm font-medium sm:flex-none ${view === entry ? "bg-white text-gray-900 shadow-sm" : "text-gray-600"}`}
              data-testid={`toggle-board-${entry}`}
            >
              {entry === "places" ? "Places" : "Communities"}
            </button>
          ))}
        </div>
        <Link href="/places" className="inline-flex items-center gap-1 text-sm font-medium text-indigo-700 hover:underline" data-testid="link-places-near-you">
          <MapPin className="h-4 w-4" /> Places near you on the map
        </Link>
      </div>

      <p className="text-sm text-gray-600">
        {view === "places"
          ? "Places that are open to a collab, with what they offer. One tap sends a pre-filled request."
          : "Communities that are open to a collab. For venues, shops and gyms."}
      </p>

      {isLoading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : isError ? (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="py-6 text-center text-sm text-red-900">
            Couldn't load the board.{" "}
            <button type="button" className="underline" onClick={() => refetch()}>Try again</button>
          </CardContent>
        </Card>
      ) : view === "places" ? (
        (data?.places ?? []).length === 0 ? (
          <Card className="border-dashed"><CardContent className="py-8 text-center text-sm text-gray-500">No places open to a collab in this city yet.</CardContent></Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(data?.places ?? []).map((card) => (
              <Card key={card.venueId} className="flex flex-col" data-testid={`place-card-${card.venueId}`}>
                <CardContent className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex items-center gap-3">
                    <Avatar initials={card.initials} photoUrl={card.photoUrl} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-gray-900">{card.name}</p>
                      <p className="truncate text-xs text-gray-500">{[card.area, card.city].filter(Boolean).join(" · ")} · On Great</p>
                    </div>
                  </div>
                  {card.when && <p className="text-sm text-gray-700">{card.when}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {card.offers.map((offer) => <Badge key={offer} variant="secondary" className="font-normal">{offer}</Badge>)}
                  </div>
                  <Button className="mt-auto w-full" onClick={() => open({ kind: "place", card })} data-testid={`button-request-place-${card.venueId}`}>
                    Collab
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        )
      ) : (data?.communities ?? []).length === 0 ? (
        <Card className="border-dashed"><CardContent className="py-8 text-center text-sm text-gray-500">No communities open to a collab in this city yet.</CardContent></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(data?.communities ?? []).map((card) => (
            <Card key={card.userId} className="flex flex-col" data-testid={`community-card-${card.userId}`}>
              <CardContent className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex items-center gap-3">
                  <Avatar initials={card.initials} photoUrl={card.photoUrl} />
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-gray-900">{card.name}</p>
                    <p className="truncate text-xs text-gray-500">{[card.what, card.city].filter(Boolean).join(" · ")}</p>
                  </div>
                </div>
                {card.looksFor && <p className="text-sm text-gray-700">{card.looksFor}</p>}
                <div className="flex flex-wrap gap-1.5">
                  {card.tags.map((tag) => <Badge key={tag} variant="secondary" className="font-normal">{tag}</Badge>)}
                </div>
                <Button className="mt-auto w-full" onClick={() => open({ kind: "community", card })} data-testid={`button-request-community-${card.userId}`}>
                  Offer your place
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {openStarters.length > 0 && (
        <section>
          <h2 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
            <Sparkles className="h-3.5 w-3.5" /> Starter ideas looking for a host
          </h2>
          <p className="mb-3 text-sm text-gray-600">People already said I'm in. Take one as host: pick the moment with the most people and make it real.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {openStarters.map((idea) => (
              <Card key={idea.id} className="border-dashed" data-testid={`starter-card-${idea.id}`}>
                <CardContent className="space-y-2 p-4">
                  <Badge variant="outline" className="font-normal">{STARTER_LABEL}</Badge>
                  <p className="font-semibold text-gray-900">{idea.title}</p>
                  {idea.description && <p className="text-sm text-gray-600">{idea.description}</p>}
                  <p className="flex items-center gap-1 text-xs text-gray-500">
                    <Users className="h-3.5 w-3.5" /> {idea.joinCount} in{idea.starter?.needs && !/^nothing$/i.test(idea.starter.needs) ? ` · Needs ${idea.starter.needs.toLowerCase()}` : ""}
                  </p>
                  <ul className="space-y-1 text-sm">
                    {idea.dateOptions.map((option) => (
                      <li key={option.id} className="flex justify-between">
                        <span>{describeDateOption(option)}</span>
                        <span className="text-gray-500">{idea.votes.find((vote) => vote.optionId === option.id)?.count ?? 0} in</span>
                      </li>
                    ))}
                  </ul>
                  <Button variant="outline" className="w-full" disabled={takeHost.isPending} onClick={() => takeHost.mutate(idea.id)} data-testid={`button-take-host-${idea.id}`}>
                    Take it as host
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      )}

      <Dialog open={!!target} onOpenChange={(next) => { if (!next) setTarget(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{target?.kind === "place" ? `Collab with ${target.card.name}` : `Offer your place to ${target?.card.name ?? ""}`}</DialogTitle>
            <DialogDescription>Their offer is the starting point. Nothing to write from scratch.</DialogDescription>
          </DialogHeader>
          {target && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                send.mutate();
              }}
            >
              <div className="rounded-lg bg-gray-50 p-3 text-sm">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-gray-500">Filled in from your profiles</p>
                {target.kind === "place" ? (
                  <>
                    <p><span className="text-gray-500">You bring:</span> {data?.me.communityName || "your group"}</p>
                    <p><span className="text-gray-500">They give:</span> {target.card.offers.join(", ").toLowerCase() || "the space"}</p>
                    {target.card.when && <p><span className="text-gray-500">When they are open:</span> {target.card.when}</p>}
                  </>
                ) : (
                  <>
                    <p><span className="text-gray-500">They bring:</span> {target.card.name}</p>
                    <p><span className="text-gray-500">You give:</span> {myVenue?.name ?? "your place"}</p>
                  </>
                )}
                <p><span className="text-gray-500">Money:</span> agreed in the deal room, nothing is booked yet</p>
              </div>

              {target.kind === "community" && myVenues.length > 1 && (
                <div>
                  <Label htmlFor="request-venue">Which place</Label>
                  <select id="request-venue" className="h-10 w-full rounded-md border px-2 text-sm" value={myVenue?.id ?? ""} onChange={(event) => setVenueId(event.target.value)}>
                    {myVenues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
                  </select>
                </div>
              )}
              {target.kind === "community" && myVenues.length === 0 && (
                <p className="text-sm text-amber-800">
                  Add your place first, then you can offer it.{" "}
                  <Link href="/venues/new" className="underline">Add a place</Link>
                </p>
              )}

              <div>
                <Label htmlFor="request-moment">When (optional)</Label>
                <Input id="request-moment" placeholder="Sat 12 Dec, 08:30 to 10:30, or every Sunday" value={moment} onChange={(event) => setMoment(event.target.value)} maxLength={120} />
              </div>
              <div>
                <Label htmlFor="request-message">Message</Label>
                <Textarea id="request-message" rows={4} value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000} />
              </div>
              <Button type="submit" className="w-full" disabled={send.isPending || !message.trim() || (target.kind === "community" && !myVenue)} data-testid="button-send-request">
                {send.isPending ? "Sending…" : "Send request"}
              </Button>
              <p className="text-xs text-gray-500">Your profile is the application: no form. You talk it through in the deal room.</p>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
