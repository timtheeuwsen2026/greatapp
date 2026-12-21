import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle, Clock, MapPin, RefreshCw, Send, XCircle, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DigitalHandshakeContract } from "@/components/DigitalHandshakeContract";
import { BookedPeopleDialog, bookingsConflict, type AffectedDate } from "@/components/SlotDateCancel";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, readableError } from "@/lib/queryClient";
import { COUNTER_SENT_STATUS_LABEL, isCounterAwaitingCreator } from "@/lib/venueOfferStatus";
import { isSingleDayExperience } from "@shared/depositRules";
import { describeVenueDealTerms } from "@shared/venueDealCard";
import { formatVenueDealSummary } from "@shared/venueDealModels";
import { savedVenueInviteTerms } from "@shared/venueInviteTerms";
import {
  VenueDealFields,
  emptyVenueOfferForm,
  isVenueOfferFormValid,
  nightsBetween,
  venueOfferFormFromContract,
  venueOfferTerms,
  type VenueOfferForm,
} from "./venueOfferForm";

/**
 * The offer screen at the top of a deal room (Tim, point 91). The same cards,
 * buttons and counter form the dashboards' Offers and Active Deals tabs had;
 * only the place changed. Accept, Counter offer and Reject never show in the
 * Deals list itself.
 */

// Every amount in euro, sign in front (Tim, Nov 2026).
const euro = (value: unknown) => `€${(Number(value) || 0).toFixed(2)}`;

export type RoomOffer = {
  viewer: "venue" | "organiser";
  stage: "negotiating" | "agreed" | "declined";
  waitingOn: "venue" | "organiser" | null;
  experienceId: string;
  card: any;
  pendingOffer: { offer: any; venue: any; experience: any } | null;
  acceptedOffer: { offer: any; venue: any; experience: any } | null;
  agreementUrl: string | null;
};

function useDealInvalidation(roomId: string) {
  const queryClient = useQueryClient();
  return () => {
    for (const key of [
      ["/api/deals"],
      [`/api/deals/${roomId}/offer`],
      [`/api/deal-rooms/${roomId}`],
      ["/api/deal-rooms"],
      ["/api/venue/pending-offers"],
      ["/api/venue/active-deals"],
      ["/api/creator/venue-offers"],
      ["/api/creator/venue-offers/accepted"],
      ["/api/creator/venue-offers/sent"],
      ["/api/creator/experiences"],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
}

/** The organiser's offer as the venue reads it, with Accept, Counter offer and Reject. */
export function VenueOfferCard({ offer, roomId }: { offer: any; roomId: string }) {
  const { toast } = useToast();
  const invalidate = useDealInvalidation(roomId);
  const [counterOpen, setCounterOpen] = useState(false);
  const [counterForm, setCounterForm] = useState<VenueOfferForm>(emptyVenueOfferForm);
  const contract = offer.contract || {};
  const counterAwaitingCreator = isCounterAwaitingCreator(contract.status);
  const isPending = String(contract.status || "") === "pending";
  // The deal closes days on which people are booked on the venue's slots:
  // the venue sees who first, and confirming cancels and refunds them (122.4).
  const [bookedGuard, setBookedGuard] = useState<{ message: string; affected: AffectedDate[] } | null>(null);

  const acceptOffer = useMutation({
    mutationFn: async ({ experienceId, cancelBookings = false }: { experienceId: string; cancelBookings?: boolean }) => {
      const res = await apiRequest("POST", `/api/venue/offers/${experienceId}/accept`, cancelBookings ? { cancelBookings: true } : {});
      return res.json();
    },
    onSuccess: (data: any) => {
      setBookedGuard(null);
      if (data.requiresPayment && data.checkoutUrl) {
        // Venue-Sponsored deal: pay the sponsorship fee in Stripe first.
        toast({ title: "Sponsorship payment required", description: data.message || "Complete payment to activate the event." });
        window.location.href = data.checkoutUrl;
        return;
      }
      invalidate();
      toast({ title: "Offer accepted", description: "The deal is agreed and the event is live." });
    },
    onError: (error: any) => {
      const conflict = bookingsConflict(error);
      if (conflict) {
        setBookedGuard(conflict);
        return;
      }
      setBookedGuard(null);
      toast({ title: "Could not accept", description: readableError(error, "Failed to accept offer"), variant: "destructive" });
    },
  });

  const rejectOffer = useMutation({
    mutationFn: (experienceId: string) => apiRequest("POST", `/api/venue/offers/${experienceId}/reject`, {}),
    onSuccess: () => {
      invalidate();
      toast({ title: "Offer rejected", description: "The organiser has been told. The deal room stays open." });
    },
    onError: (error: any) => toast({ title: "Could not reject", description: readableError(error, "Failed to reject offer"), variant: "destructive" }),
  });

  const counterOffer = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/venue/offers/${offer.id}/counter`, {
        model: counterForm.model,
        terms: venueOfferTerms(counterForm),
        message: counterForm.message,
      });
      return response.json();
    },
    onSuccess: () => {
      setCounterOpen(false);
      setCounterForm(emptyVenueOfferForm());
      invalidate();
      toast({ title: "Counter offer sent", description: "The organiser can now accept or decline your terms." });
    },
    onError: (error: any) => toast({ title: "Counter offer failed", description: error?.message || "Failed to submit counter offer", variant: "destructive" }),
  });

  return (
    <Card
      className={counterAwaitingCreator ? "border-blue-200 dark:border-blue-800" : "border-amber-200 dark:border-amber-800"}
      data-testid="room-venue-offer"
    >
      <CardContent className="p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold">{offer.title}</h3>
              <Badge
                className={counterAwaitingCreator ? "border-blue-300 bg-blue-100 text-blue-800" : "border-amber-300 bg-amber-100 text-amber-800"}
                data-testid={`venue-offer-status-${offer.id}`}
              >
                {counterAwaitingCreator
                  ? <><Send className="mr-1 h-3 w-3" />{COUNTER_SENT_STATUS_LABEL}</>
                  : <><Clock className="mr-1 h-3 w-3" />Incoming offer</>}
              </Badge>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
              <div>
                <p className="text-xs text-gray-500">Start date</p>
                <p className="font-medium">{offer.startDate ? new Date(offer.startDate).toLocaleDateString() : "—"}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500">End date</p>
                <p className="font-medium">{offer.endDate ? new Date(offer.endDate).toLocaleDateString() : "—"}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500">Max capacity</p>
                <p className="font-medium">{offer.maxParticipants ?? "—"} people</p>
              </div>
              <div>
                <p className="text-xs text-gray-500">Ticket price</p>
                <p className="font-medium">{Number(offer.price) > 0 ? `${euro(offer.price)} per person` : "Free"}</p>
              </div>
            </div>
            <DigitalHandshakeContract
              contract={contract}
              price={offer.price}
              maxParticipants={offer.maxParticipants}
              currency={offer.currency}
              nights={nightsBetween(offer.startDate, offer.endDate)}
              eventUrl={`/experience/${offer.slug || offer.id}`}
              addons={offer.dealAddons}
              barterTerms={offer.barterTerms}
              minimumGroup={offer.minimumGroup ?? null}
              history={offer.history}
              agreementUrl={contract?.id ? `/deals/venue/${offer.id}` : null}
            />
          </div>

          {counterAwaitingCreator ? (
            <div className="max-w-56 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-200">
              Your counter offer is with the organiser. Nothing to do until they answer.
            </div>
          ) : isPending ? (
            <div className="flex shrink-0 gap-2 md:flex-col">
              <Button
                className="flex-1 bg-green-600 text-white hover:bg-green-700 md:flex-none"
                onClick={() => acceptOffer.mutate({ experienceId: offer.id })}
                disabled={acceptOffer.isPending}
                data-testid="button-room-accept-offer"
              >
                <CheckCircle className="mr-1 h-4 w-4" />
                Accept
              </Button>
              <Button
                variant="outline"
                className="flex-1 border-blue-300 text-blue-700 hover:bg-blue-50 md:flex-none"
                onClick={() => {
                  setCounterForm(venueOfferFormFromContract(contract, offer.linkedVenueId || offer.venue?.id || ""));
                  setCounterOpen(true);
                }}
                disabled={counterOffer.isPending}
                data-testid="button-room-counter-offer"
              >
                <RefreshCw className="mr-1 h-4 w-4" />
                Counter offer
              </Button>
              <Button
                variant="outline"
                className="flex-1 border-red-300 text-red-600 hover:bg-red-50 md:flex-none"
                onClick={() => rejectOffer.mutate(offer.id)}
                disabled={rejectOffer.isPending}
                data-testid="button-room-reject-offer"
              >
                <XCircle className="mr-1 h-4 w-4" />
                Reject
              </Button>
            </div>
          ) : null}
        </div>
      </CardContent>

      <Dialog open={counterOpen} onOpenChange={setCounterOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Counter offer: {offer.title}</DialogTitle>
            <DialogDescription>
              Change the organiser's terms. The organiser answers your counter offer before the venue is confirmed.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {offer.contract && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                <p className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-200">The organiser's offer</p>
                <DigitalHandshakeContract
                  contract={offer.contract}
                  price={offer.price}
                  maxParticipants={offer.maxParticipants}
                  currency={offer.currency}
                  nights={nightsBetween(offer.startDate, offer.endDate)}
                  addons={offer.dealAddons}
                  barterTerms={offer.barterTerms}
                  minimumGroup={offer.minimumGroup ?? null}
                />
              </div>
            )}
            <VenueDealFields
              form={counterForm}
              setForm={setCounterForm}
              currency={offer.currency}
              allowUntracked={offer.manualDealUnlocked === true}
              isDaytime={isSingleDayExperience({
                experienceType: offer.experienceType,
                startDate: offer.startDate,
                endDate: offer.endDate,
              })}
            />
            <div>
              <Label>Message to the organiser (optional)</Label>
              <Textarea
                placeholder="Explain the terms you propose…"
                rows={3}
                value={counterForm.message}
                onChange={(event) => setCounterForm((current) => ({ ...current, message: event.target.value }))}
              />
            </div>
            <Button
              className="w-full bg-blue-600 text-white hover:bg-blue-700"
              onClick={() => counterOffer.mutate()}
              disabled={counterOffer.isPending || !isVenueOfferFormValid(counterForm, offer.manualDealUnlocked === true)}
              data-testid="button-room-send-counter"
            >
              <Send className="mr-2 h-4 w-4" />
              {counterOffer.isPending ? "Sending…" : "Send counter offer"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <BookedPeopleDialog
        open={!!bookedGuard}
        title="Accept this deal?"
        message={bookedGuard?.message || ""}
        affected={bookedGuard?.affected ?? []}
        confirmLabel="Accept and refund everyone"
        pending={acceptOffer.isPending}
        onConfirm={() => acceptOffer.mutate({ experienceId: offer.id, cancelBookings: true })}
        onClose={() => setBookedGuard(null)}
      />
    </Card>
  );
}

const MODEL_LABELS: Record<string, string> = {
  access_only: "Access only / pay at the counter",
  fixed_fee: "Flat fee",
  per_head: "Per head",
  minimum_spend: "Minimum spend",
  revenue_share: "Revenue share (%)",
  venue_sponsored: "Venue-sponsored (the venue pays you)",
  upfront_rental: "Upfront rental (you pay the venue)",
};

/** A venue's bid or counter offer as the organiser reads it, with Accept and Decline. */
export function IncomingVenueOfferCard({ row, roomId }: { row: { offer: any; venue: any; experience: any }; roomId: string }) {
  const { toast } = useToast();
  const invalidate = useDealInvalidation(roomId);
  const offer = row.offer ?? {};
  const venue = row.venue ?? {};
  const experience = row.experience ?? {};
  const terms = offer.terms ?? {};
  const deal = describeVenueDealTerms(offer.model, terms);

  const acceptVenueOffer = useMutation({
    mutationFn: async (offerId: string) => {
      const res = await apiRequest("POST", `/api/creator/venue-offers/${offerId}/accept`, {});
      return res.json();
    },
    onSuccess: (data: any) => {
      if (data.requiresPayment && data.checkoutUrl) {
        // Upfront rental: pay the venue's rental fee in Stripe first.
        toast({ title: "Rental payment required", description: data.message || "Complete payment to activate the event." });
        window.location.href = data.checkoutUrl;
        return;
      }
      invalidate();
      toast({
        title: data.awaitingVenuePayment ? "Counter offer accepted" : "Venue confirmed",
        description: data.message || (data.awaitingVenuePayment
          ? "The venue can now pay its sponsorship."
          : "The venue is confirmed for your event."),
      });
    },
    onError: (error: any) => toast({ title: "Could not accept", description: readableError(error, "Failed to accept offer"), variant: "destructive" }),
  });

  const declineVenueOffer = useMutation({
    mutationFn: (offerId: string) => apiRequest("POST", `/api/creator/venue-offers/${offerId}/decline`, {}),
    onSuccess: () => {
      invalidate();
      toast({ title: "Offer declined", description: "The venue has been told. The deal room stays open." });
    },
    onError: (error: any) => toast({ title: "Could not decline", description: readableError(error, "Failed to decline offer"), variant: "destructive" }),
  });

  return (
    <Card className="border-blue-200 dark:border-blue-800" data-testid="room-incoming-venue-offer">
      <CardContent className="p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex-1 space-y-3">
            <div>
              <p className="mb-1 text-xs text-gray-500">
                For event: <strong>{experience.title || offer.experienceId}</strong>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-semibold">{venue.name || "Venue"}</h3>
                <Badge className="border-blue-300 bg-blue-100 text-blue-800">
                  <AlertCircle className="mr-1 h-3 w-3" />Incoming offer
                </Badge>
              </div>
              {venue.city && (
                <p className="mt-1 flex items-center gap-1 text-sm text-gray-500">
                  <MapPin className="h-3 w-3" />{venue.city}
                </p>
              )}
            </div>
            <div className="space-y-1 rounded-lg border bg-gray-50 p-3 text-sm dark:bg-gray-900">
              <p className="mb-1 text-xs font-semibold text-gray-600">The venue's terms</p>
              <p><span className="text-gray-500">Deal:</span> <strong>{MODEL_LABELS[offer.model] ?? offer.model}</strong></p>
              {deal && <p data-testid="room-incoming-offer-terms">{deal}</p>}
              {offer.model === "upfront_rental" && (
                <p className="text-xs text-orange-700">You pay this rental fee when you accept.</p>
              )}
            </div>
            {offer.message && (
              <p className="border-l-2 border-blue-300 pl-3 text-sm italic text-gray-600">"{offer.message}"</p>
            )}
          </div>
          <div className="flex shrink-0 gap-2 md:flex-col">
            <Button
              className="flex-1 bg-green-600 text-white hover:bg-green-700 md:flex-none"
              onClick={() => acceptVenueOffer.mutate(offer.id)}
              disabled={acceptVenueOffer.isPending}
              data-testid="button-room-accept-venue-offer"
            >
              <CheckCircle className="mr-1 h-4 w-4" />Accept
            </Button>
            <Button
              variant="outline"
              className="flex-1 border-red-300 text-red-600 hover:bg-red-50 md:flex-none"
              onClick={() => declineVenueOffer.mutate(offer.id)}
              disabled={declineVenueOffer.isPending}
              data-testid="button-room-decline-venue-offer"
            >
              <XCircle className="mr-1 h-4 w-4" />Decline
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/** An email invite to a venue that is not on Great: it waits on the venue, and can be sent again. */
export function SentVenueInviteCard({ invite }: { invite: any }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Invitations get lost in spam folders. Resending mails the same link again.
  const resendVenueInvite = useMutation({
    mutationFn: async (inviteId: string) => {
      const res = await apiRequest("POST", `/api/creator/venue-invites/${inviteId}/resend`, {});
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/creator/venue-invites"] });
      queryClient.invalidateQueries({ queryKey: ["/api/deals"] });
      toast({
        title: "Invitation resent",
        description: data?.email ? `A fresh copy is on its way to ${data.email}.` : "A fresh copy is on its way to the venue.",
      });
    },
    onError: (error: any) => toast({
      title: "Could not resend",
      description: readableError(error, "Please try again in a moment."),
      variant: "destructive",
    }),
  });
  const date = (value: any) => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  return (
    <Card data-testid={`sent-venue-invite-${invite.id}`}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base">{invite.venueName}</CardTitle>
            <CardDescription className="mt-1">
              {invite.experienceTitle}
              {invite.email ? ` · ${invite.email}` : ""}
            </CardDescription>
          </div>
          <Badge variant="secondary">Awaiting venue</Badge>
        </div>
      </CardHeader>
      <CardContent className="text-sm text-gray-600 dark:text-gray-400">
        {invite.proposedModel && (
          <p>Proposed: {formatVenueDealSummary(invite.proposedModel, savedVenueInviteTerms(invite), invite.currency)}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs">
            Sent {invite.sentAt ? date(invite.sentAt) : "recently"}
            {invite.lastSentAt && invite.sentAt
              && new Date(invite.lastSentAt).getTime() - new Date(invite.sentAt).getTime() > 60000
              && ` · last sent ${date(invite.lastSentAt)}`}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => resendVenueInvite.mutate(invite.id)}
            disabled={resendVenueInvite.isPending}
            data-testid={`button-resend-venue-invite-${invite.id}`}
          >
            <Send className="mr-1.5 h-3.5 w-3.5" />
            {resendVenueInvite.isPending && resendVenueInvite.variables === invite.id ? "Sending…" : "Resend invite"}
          </Button>
        </div>
        <p className="mt-1 text-xs text-gray-500">
          Didn't arrive? Resending emails the same link again. The venue's first link keeps working.
        </p>
        <p className="mt-3 text-xs text-gray-500">
          The venue is not on Great yet. When it signs up with this link, this becomes a deal room with a chat.
        </p>
      </CardContent>
    </Card>
  );
}

/**
 * The offer at the top of a venue deal room. Nothing when the room is not
 * about a venue deal (a collab idea): its own terms panel shows instead.
 */
export function useRoomOffer(roomId: string) {
  return useQuery<{ offer: RoomOffer | null }>({
    queryKey: [`/api/deals/${roomId}/offer`],
    refetchInterval: 30_000,
  });
}

export function VenueDealPanel({ roomId }: { roomId: string }) {
  const { data } = useRoomOffer(roomId);
  const offer = data?.offer ?? null;
  if (!offer) return null;
  const event = offer.card || {};
  const contract = event.contract;

  if (offer.stage === "agreed") {
    const agreed = offer.acceptedOffer?.offer;
    return (
      <Card className="border-green-200 bg-green-50/40 dark:border-green-800 dark:bg-green-900/10" data-testid="room-agreed-offer">
        <CardContent className="space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Agreed terms</h3>
            <Badge className="border-green-300 bg-green-100 text-green-800"><CheckCircle className="mr-1 h-3 w-3" />Agreed</Badge>
          </div>
          <DigitalHandshakeContract
            title="Agreed terms"
            viewer={offer.viewer === "organiser" ? "organiser" : undefined}
            contract={contract ? { ...contract, status: "accepted" } : { ...(agreed ?? {}), status: "accepted" }}
            price={event.price}
            maxParticipants={event.maxParticipants}
            currency={event.currency}
            nights={nightsBetween(event.startDate, event.endDate)}
            eventUrl={`/experience/${event.slug || event.id}`}
            addons={event.dealAddons}
            barterTerms={event.barterTerms}
            minimumGroup={event.minimumGroup ?? null}
            history={event.history}
            agreementUrl={offer.agreementUrl}
          />
        </CardContent>
      </Card>
    );
  }

  if (offer.stage === "declined") {
    return (
      <Card className="border-gray-200" data-testid="room-declined-offer">
        <CardContent className="p-4 text-sm text-gray-600">
          The last offer was declined. The room stays open: you can keep talking here, and a new offer for this event comes back to this room.
        </CardContent>
      </Card>
    );
  }

  // Negotiating.
  if (offer.viewer === "venue") {
    if (contract) return <VenueOfferCard offer={event} roomId={roomId} />;
    const mine = offer.pendingOffer?.offer;
    return (
      <Card className="border-blue-200" data-testid="room-sent-bid">
        <CardContent className="space-y-1 p-4 text-sm text-gray-700">
          <p className="font-semibold">Your offer to host</p>
          {mine && <p>{describeVenueDealTerms(mine.model, mine.terms || {})}</p>}
          <p className="text-gray-500">Awaiting organiser. Nothing to do until they answer.</p>
        </CardContent>
      </Card>
    );
  }

  if (offer.pendingOffer) return <IncomingVenueOfferCard row={offer.pendingOffer} roomId={roomId} />;

  return (
    <Card className="border-amber-200" data-testid="room-sent-offer">
      <CardContent className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Your offer{event.venue?.name ? ` to ${event.venue.name}` : ""}</h3>
          <Badge variant="secondary">Awaiting venue</Badge>
        </div>
        {contract && (
          <DigitalHandshakeContract
            viewer="organiser"
            contract={contract}
            price={event.price}
            maxParticipants={event.maxParticipants}
            currency={event.currency}
            nights={nightsBetween(event.startDate, event.endDate)}
            eventUrl={`/experience/${event.slug || event.id}`}
            addons={event.dealAddons}
            barterTerms={event.barterTerms}
            minimumGroup={event.minimumGroup ?? null}
            history={event.history}
            agreementUrl={offer.agreementUrl}
          />
        )}
        <p className="text-sm text-gray-500">The venue answers first: it can accept, send a counter offer or decline.</p>
        {offer.agreementUrl && (
          <Link href={offer.agreementUrl} className="text-sm font-medium text-primary hover:underline">View the deal</Link>
        )}
      </CardContent>
    </Card>
  );
}
