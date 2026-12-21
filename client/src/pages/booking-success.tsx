import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { orderAddons } from "@shared/eventOrders";
import { Link, useLocation } from "wouter";
import { useStripe, Elements, PaymentElement, useElements } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import Navigation from "@/components/navigation";
import TicketQr from "@/components/TicketQr";
import { checkInWaitsForGroup, testBookingNote } from "@shared/participantStatus";
import MVGProgressWidget from "@/components/MVGProgressWidget";
import ParticipantReferralPerkCard from "@/components/participant-referral-perk-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { CheckCircle, Calendar, MapPin, Users, ArrowLeft, CreditCard, Clock, Ticket, Loader2, XCircle, Share2 } from "lucide-react";
import { normalizeImageUrl } from "@/lib/utils";
import { formatCapacityParticipantCount } from "@/lib/participantCounts";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { isBookingCancelled } from "@shared/bookingCancellation";
import { groupPaidLine, needsPeopleLabel } from "@shared/groupCount";
import { isSlotEventSlug, slotHoldLine } from "@shared/venueOpenSlots";
import { getAttribution, clearAttribution } from "@/hooks/usePromoterAttribution";
import ProfileCompletionPrompt from "@/components/ProfileCompletionPrompt";
import { ensurePostCheckoutReferral } from "@/lib/postCheckoutReferral";
import { getStripePublishableKey } from "@/lib/stripeKey";

const stripePublishableKey = getStripePublishableKey();

const stripePromise = stripePublishableKey
  ? loadStripe(stripePublishableKey)
  : Promise.resolve(null);

type Experience = {
  id: string;
  title: string;
  shortDescription?: string;
  price: number;
  startDate: string;
  endDate: string;
  location: string;
  maxParticipants: number;
  currentParticipants: number;
  coverImageUrl?: string;
  requireMinimumParticipants?: boolean;
  minimumParticipants?: number;
  mvgMin?: number;
  mvgDeadline?: string;
  currency?: string;
  status?: string;
  lifecycleStatus?: 'forming' | 'confirmed' | 'cancelled';
  participantReferralDealType?: string | null;
  participantReferralCommissionPct?: string | number | null;
  participantReferralMilestoneAttendeeTarget?: string | number | null;
  participantReferralMilestoneRewardDescription?: string | null;
};

type Booking = {
  id: string;
  experienceId: string;
  userId: string;
  amount: string;
  totalPrice: string;
  isDepositOnly: boolean;
  depositAmount: string;
  balanceAmount: string;
  balanceDueDate: string | null;
  balancePaid: boolean;
  status: string;
  cancelledAt?: string | null;
  depositStatus?: string | null;
  stripePaymentIntentId: string;
  ticketSkuId: string | null;
  ticketName: string | null;
  createdAt: string;
  addonItems?: Array<{ name?: string; quantity?: number; total?: number }> | null;
  addonName?: string | null;
  addonQuantity?: number | null;
  addonTotal?: string | number | null;
  /** Made by a test account: holds the place, left out of the counts (Tim, 18 Dec). */
  testPayment?: boolean | null;
};

// apiRequest rejects with "<status>: <raw body>"; pull the human message back out.
const readableApiError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const jsonStart = raw.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      if (typeof parsed?.message === "string") return parsed.message;
    } catch {
      // fall through to the raw string
    }
  }
  return raw || "We could not confirm this payment.";
};

const formatCurrency = (amount: number | string | undefined | null, currency?: string | null) => {
  const numAmount = typeof amount === 'string' ? parseFloat(amount) : (amount || 0);
  const currencyCode = (currency || 'EUR').toUpperCase();
  const symbols: Record<string, string> = {
    USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'C$', AUD: 'A$', CHF: 'CHF '
  };
  const symbol = symbols[currencyCode] || currencyCode + ' ';
  return `${symbol}${numAmount.toFixed(2)}`;
};

function BalancePaymentForm({ bookingId, amount, currency, onSuccess }: { 
  bookingId: string; 
  amount: number; 
  currency: string;
  onSuccess: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);

  const confirmMutation = useMutation({
    mutationFn: async (paymentIntentId: string) => {
      const res = await apiRequest("POST", `/api/bookings/${bookingId}/pay-balance/confirm`, {
        paymentIntentId,
      });
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/bookings", bookingId] });
      queryClient.invalidateQueries({ queryKey: ["/api/bookings/my-bookings"] });
      toast({
        title: "Balance Paid!",
        description: "Your booking is now fully paid.",
      });
      onSuccess();
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        // apiRequest rejects with "<status>: <raw body>"; the attendee should
        // see the server's sentence, not the JSON around it.
        description: readableError(error, "Failed to confirm balance payment"),
        variant: "destructive",
      });
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;

    setIsProcessing(true);

    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        redirect: "if_required",
      });

      if (error) {
        toast({
          title: "Payment Failed",
          description: error.message || "Payment could not be processed",
          variant: "destructive",
        });
      } else if (paymentIntent && (paymentIntent.status === "succeeded" || paymentIntent.status === "requires_capture")) {
        confirmMutation.mutate(paymentIntent.id);
      }
    } catch (err: any) {
      toast({
        title: "Payment Error",
        description: err.message || "An unexpected error occurred",
        variant: "destructive",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <PaymentElement />
      <Button
        type="submit"
        className="w-full bg-amber-600 hover:bg-amber-700 text-white"
        disabled={!stripe || isProcessing || confirmMutation.isPending}
        data-testid="pay-balance-submit"
      >
        {isProcessing || confirmMutation.isPending ? (
          <>
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            Processing...
          </>
        ) : (
          <>
            <CreditCard className="h-4 w-4 mr-2" />
            Pay Remaining Balance {formatCurrency(amount, currency)}
          </>
        )}
      </Button>
    </form>
  );
}

export default function BookingSuccess() {
  const [, setLocation] = useLocation();
  const [experienceId] = useState<string | null>(() => new URLSearchParams(window.location.search).get("experience"));
  const [bookingId, setBookingId] = useState<string | null>(() => new URLSearchParams(window.location.search).get("booking"));
  // Stripe appends these when a redirect-based payment method (iDEAL, Bancontact,
  // full-page 3DS) sends the buyer back here. In that flow the checkout tab was
  // unloaded before it could create the booking, so we rebuild it from the payment.
  const [redirectPayment] = useState<{ paymentIntentId: string | null; clientSecret: string | null; status: string | null }>(() => {
    const search = new URLSearchParams(window.location.search);
    return {
      paymentIntentId: search.get("payment_intent"),
      clientSecret: search.get("payment_intent_client_secret"),
      status: search.get("redirect_status"),
    };
  });
  const [finalizeState, setFinalizeState] = useState<'idle' | 'working' | 'failed'>('idle');
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const finalizeStartedRef = useRef(false);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [balanceJustPaid, setBalanceJustPaid] = useState(false);
  const { toast } = useToast();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();

  const { data: experience, isLoading } = useQuery<Experience>({
    queryKey: ["/api/experiences", experienceId],
    enabled: !!experienceId,
  });

  // Booking lookups only run once the session is loaded. Firing them during
  // auth hydration cached a 401 and the page declared "we couldn't verify this
  // booking" to a buyer who was merely half a second early.
  const { data: bookingDirect, isLoading: bookingDirectLoading } = useQuery<Booking>({
    queryKey: ["/api/bookings", bookingId],
    enabled: !!bookingId && isAuthenticated,
  });

  const { data: myBookings, isLoading: myBookingsLoading } = useQuery<Array<Booking & { experience?: any }>>({
    queryKey: ["/api/bookings/my-bookings"],
    enabled: !!experienceId && !bookingId && isAuthenticated,
  });

  const { data: participantProfileStatus, isLoading: participantProfileLoading } = useQuery<{ hasProfile: boolean }>({
    queryKey: ["/api/participant-profile/status"],
    enabled: isAuthenticated,
    retry: false,
  });

  // Without a booking id the page has to choose among this person's bookings
  // for the event. Since attendees can cancel and book again, the newest row
  // can be the one they cancelled while the new one is still being written —
  // and picking it would show "no longer active" to someone who just paid and
  // skip the recovery below. So: the booking this payment belongs to if there
  // is one, else the newest live booking. A returning payment with no live
  // booking yet is left to the recovery; only a plain visit falls back to the
  // newest row, cancelled or not.
  const booking: Booking | undefined = bookingDirect || (() => {
    if (!myBookings || !experienceId) return undefined;
    const forEvent = myBookings
      .filter((b: any) => b.experienceId === experienceId)
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const forThisPayment = redirectPayment.paymentIntentId
      ? forEvent.find((b: any) => b.stripePaymentIntentId === redirectPayment.paymentIntentId)
      : undefined;
    if (forThisPayment) return forThisPayment;
    const live = forEvent.find((b: any) => !isBookingCancelled(b) && b.status !== 'refunded');
    if (live) return live;
    return redirectPayment.paymentIntentId ? undefined : forEvent[0];
  })();
  const bookingLookupLoading = bookingId
    ? bookingDirectLoading
    : !!experienceId && myBookingsLoading;

  // ── Recover a booking after a redirect-based payment ────────────────────
  // The buyer was sent to their bank / iDEAL and came back to this page, so the
  // checkout tab never got to POST /api/bookings. The money is already captured,
  // and everything needed to rebuild the booking is on the PaymentIntent.
  useEffect(() => {
    const paymentWasDeclined = redirectPayment.status === 'failed' || redirectPayment.status === 'canceled';
    if (
      booking
      || bookingLookupLoading
      // Wait for the session — finalizing before the token is loaded turned a
      // successful payment into a 401 "we couldn't finish this booking".
      || authLoading
      || !isAuthenticated
      || !redirectPayment.paymentIntentId
      || paymentWasDeclined
      || finalizeStartedRef.current
    ) {
      return;
    }

    finalizeStartedRef.current = true;
    setFinalizeState('working');

    (async () => {
      try {
        const attribution = getAttribution();
        const response = await apiRequest("POST", "/api/bookings/finalize-payment", {
          paymentIntentId: redirectPayment.paymentIntentId,
          clientSecret: redirectPayment.clientSecret,
          promoterId: attribution.promoterId,
          referralCode: attribution.referralCode,
          shareToken: attribution.shareToken,
        });
        const data = await response.json();
        const recoveredId = data?.booking?.id;
        if (!recoveredId) throw new Error(data?.message || "Booking could not be confirmed");

        clearAttribution();
        queryClient.invalidateQueries({ queryKey: ["/api/bookings/my-bookings"] });
        queryClient.invalidateQueries({ queryKey: ["/api/experiences", experienceId] });
        queryClient.invalidateQueries({ queryKey: ["/api/experiences", experienceId, "booking-stats"] });

        if (experienceId) {
          await ensurePostCheckoutReferral(experienceId, user?.id, recoveredId).catch((error) => {
            console.warn("Referral link will be retried later", error);
          });
        }

        setBookingId(recoveredId);
        setFinalizeState('idle');
      } catch (error: any) {
        console.error("[booking-success] could not finalize redirect payment:", error);
        setFinalizeError(readableApiError(error));
        setFinalizeState('failed');
      }
    })();
  }, [booking, bookingLookupLoading, authLoading, isAuthenticated, redirectPayment, experienceId, user?.id]);

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const handlePayBalance = async () => {
    if (!booking) return;
    
    try {
      const res = await apiRequest("POST", `/api/bookings/${booking.id}/pay-balance/create-intent`);
      const data = await res.json();
      setClientSecret(data.clientSecret);
      setShowPaymentForm(true);
    } catch (error: any) {
      toast({
        title: "Error",
        description: readableError(error, "Could not initiate balance payment"),
        variant: "destructive",
      });
    }
  };

  const handleBalancePaymentSuccess = () => {
    setShowPaymentForm(false);
    setClientSecret(null);
    setBalanceJustPaid(true);
    queryClient.invalidateQueries({ queryKey: ["/api/bookings", bookingId] });
    queryClient.invalidateQueries({ queryKey: ["/api/bookings/my-bookings"] });
  };

  // The booking itself is over — cancelled by the attendee, refunded, or
  // stamped cancelled — whatever the event is doing. It is the same rule the
  // pay-balance endpoints apply, so this page never offers a balance they
  // would refuse with a 409. A `failed` booking is not closed: a declined
  // balance card can be retried with another one.
  const bookingClosed = !!booking && (isBookingCancelled(booking) || booking.status === 'refunded');
  const eventCalledOff = experience?.status === 'cancelled' || experience?.lifecycleStatus === 'cancelled';
  const isCancelled = bookingClosed || eventCalledOff;

  // An event is called off for more than one reason — the group missing its
  // minimum, or an organiser or admin archiving it, which moves no money at
  // all — and a deposit taken upfront is not something the failure run
  // returns. So the page only says the group failed when it did, and only
  // says money came back when the booking records that it did.
  const groupFailed = (experience as any)?.mvgStatus === 'failed';
  const bookingWasFree = !!booking
    && parseFloat(String(booking.amount ?? "0")) <= 0
    && !String(booking.stripePaymentIntentId || '').startsWith('pi_');
  const paymentRecordedReturned = !!booking && booking.depositStatus === 'refunded';
  // "0 / 10 participants" right after booking reads as a mistake to a test
  // account, whose bookings are left out of the counts: say why, as My bookings does.
  const testNote = testBookingNote(booking, experience);

  const participantProfileMissing = participantProfileStatus?.hasProfile === false;

  // A first-time buyer used to be redirected straight into profile onboarding
  // from here, so they never saw their confirmation, their referral link or the
  // share card — at the exact moment they were most likely to share. They land
  // on this page now and are invited to finish the profile from it instead.
  const showProfilePrompt =
    !participantProfileLoading && participantProfileMissing && !isCancelled && !!booking;


  if (isLoading || bookingLookupLoading || authLoading) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <div className="animate-pulse space-y-6">
            <div className="h-8 bg-gray-200 rounded w-1/2"></div>
            <div className="h-64 bg-gray-200 rounded"></div>
          </div>
        </div>
      </div>
    );
  }

  // No session — the buyer may have paid in another tab, or the redirect from
  // the bank came back to a browser context without their login. Send them
  // through sign-in and back to this exact URL so the recovery still runs;
  // never show a paid customer a dead end.
  if (!isAuthenticated) {
    const returnTo = window.location.pathname + window.location.search;
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="mx-auto max-w-2xl px-4 py-16 text-center">
          <CheckCircle className="mx-auto h-14 w-14 text-green-500" />
          <h1 className="mt-5 text-2xl font-bold text-gray-900" data-testid="signin-required-heading">
            {redirectPayment.paymentIntentId ? "Payment received — sign in to finish" : "Sign in to see your booking"}
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-gray-600">
            {redirectPayment.paymentIntentId
              ? "Your payment went through. Sign in with the account you used to book and we'll attach it automatically."
              : "This page shows your booking once you're signed in."}
          </p>
          <div className="mt-6">
            <Button
              onClick={() => { window.location.href = `/login?returnTo=${encodeURIComponent(returnTo)}`; }}
              data-testid="signin-required-button"
            >
              Sign in to continue
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!experience) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12 text-center">
          <p className="text-red-600 text-lg">Experience not found.</p>
          <Link href="/">
            <Button className="mt-4">Back to Home</Button>
          </Link>
        </div>
      </div>
    );
  }

  const paymentWasDeclined = redirectPayment.status === 'failed' || redirectPayment.status === 'canceled';

  if (!booking && finalizeState === 'working') {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="mx-auto max-w-2xl px-4 py-20 text-center">
          <Loader2 className="mx-auto h-12 w-12 animate-spin text-primary" />
          <h1 className="mt-6 text-2xl font-bold text-gray-900" data-testid="finalizing-heading">
            Confirming your payment…
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-gray-600">
            Your payment went through. We're finishing your booking now — this only takes a moment.
          </p>
        </div>
      </div>
    );
  }

  if (!booking) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="mx-auto max-w-2xl px-4 py-16 text-center">
          <XCircle className="mx-auto h-14 w-14 text-amber-500" />
          <h1 className="mt-5 text-2xl font-bold text-gray-900" data-testid="booking-required-heading">
            {paymentWasDeclined
              ? "Your payment didn't go through"
              : finalizeState === 'failed'
                ? "We couldn't finish this booking"
                : "We couldn't verify this booking"}
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-gray-600">
            {paymentWasDeclined
              ? "Your bank didn't complete the payment, so nothing was charged and no spot was reserved. You can try again below."
              : finalizeState === 'failed'
                ? `Your payment was received but we couldn't attach it to a booking. ${finalizeError ?? ''} Please contact support with this reference: ${redirectPayment.paymentIntentId} — we can see the payment and will confirm your spot.`
                : "This confirmation page is available after a completed checkout. Open your confirmed trip from My Bookings or complete checkout first."}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/my-bookings">
              <Button>My Bookings</Button>
            </Link>
            <Link href={`/checkout/${experience.id}`}>
              <Button variant="outline">Complete Checkout</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isDeposit = booking.isDepositOnly === true && !balanceJustPaid;
  const isFullyPaid = booking.balancePaid === true || booking.status === "fully_paid" || balanceJustPaid;
  const hasOutstandingBalance = isDeposit && !isFullyPaid && !bookingClosed && parseFloat(booking.balanceAmount || "0") > 0;
  const currency = experience.currency || 'EUR';

  if (isCancelled) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
          <div className="text-center space-y-6">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-red-100 rounded-full">
              <XCircle className="w-9 h-9 text-red-500" />
            </div>
            {eventCalledOff ? (
              <>
                <div>
                  <h1 className="text-2xl font-bold text-gray-900 mb-2" data-testid="cancelled-heading">
                    This experience was cancelled
                  </h1>
                  <p className="text-gray-600 max-w-lg mx-auto" data-testid="cancelled-message">
                    {groupFailed ? (
                      <>The minimum group size for <strong>{experience.title}</strong> was not reached by the deadline, so the experience has been cancelled.</>
                    ) : (
                      <><strong>{experience.title}</strong> has been cancelled by the organiser.</>
                    )}
                  </p>
                </div>
                {!bookingWasFree && (
                  <div className="bg-blue-50 border border-blue-200 rounded-xl p-5 text-left space-y-2" data-testid="refund-info">
                    <p className="font-semibold text-blue-900">What happens with your money?</p>
                    <p className="text-sm text-blue-800">
                      {paymentRecordedReturned ? (
                        <>Your payment has been returned to your original payment method. Depending on your bank, it typically appears within <strong>3–5 business days</strong>.</>
                      ) : (
                        <>If you were charged for this booking, contact the organiser about a refund. My Bookings shows its current payment status.</>
                      )}
                    </p>
                  </div>
                )}
              </>
            ) : (
              // The event is still on; only this booking has ended. Nothing
              // is said about the group, which this booking no longer
              // decides, or about money the page does not know the fate of.
              <div>
                <h1 className="text-2xl font-bold text-gray-900 mb-2" data-testid="cancelled-heading">
                  This booking is no longer active
                </h1>
                <p className="text-gray-600 max-w-lg mx-auto" data-testid="cancelled-message">
                  Your booking for <strong>{experience.title}</strong> has been cancelled, so there is no balance left to pay. My Bookings shows what happened to its payment.
                </p>
              </div>
            )}
            <div className="space-y-3 pt-2">
              <Link href="/experiences">
                <Button className="w-full bg-gray-900 hover:bg-gray-800 text-white">
                  Browse other experiences
                </Button>
              </Link>
              <Link href="/my-bookings">
                <Button variant="outline" className="w-full">
                  View all my bookings
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white">
      <Navigation />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-green-100 rounded-full mb-4">
            <CheckCircle className="w-8 h-8 text-green-600" />
          </div>
          <h1 className="text-3xl font-bold text-gray-900 mb-2" data-testid="confirmation-heading">
            {balanceJustPaid 
              ? "Fully Paid!" 
              : isDeposit 
                ? "Deposit Paid Successfully!" 
                : "Booking Confirmed!"}
          </h1>
          <p className="text-lg text-gray-600 max-w-2xl mx-auto" data-testid="confirmation-message">
            {balanceJustPaid
              ? "Your booking is now fully paid. No remaining balance."
              : experience.requireMinimumParticipants && experience.lifecycleStatus !== "confirmed"
                // Said once, here (Tim, 8 Dec), with the real number and deadline.
                // A paid open slot time only holds the card until the minimum (Tim, 11 Dec).
                ? ["pending", "deposit_authorized"].includes(String((booking as any)?.status)) && isSlotEventSlug((experience as any).slug)
                  ? slotHoldLine(experience.minimumParticipants ?? experience.mvgMin, experience.mvgDeadline)
                  : groupPaidLine(experience.minimumParticipants ?? experience.mvgMin, experience.mvgDeadline, isDeposit ? "Deposit paid" : "Paid")
                : isDeposit
                  ? "You have secured your spot by paying the deposit. The remaining balance is due before the deadline."
                  : "Your booking is fully paid. No remaining balance."
            }
          </p>
        </div>

        {/* The confirmation lands first, then the profile ask is raised on top
            of it — inline it was easy to scroll straight past. */}
        {showProfilePrompt && (
          <ProfileCompletionPrompt experienceId={experienceId} bookingId={booking?.id} />
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="space-y-6">
            {/* The check-in code, offered at the moment the ticket is real.
                This is the first place a participant looks for it. */}
            {booking?.id && (
              <Card>
                <CardHeader>
                  <CardTitle>Your check-in code</CardTitle>
                </CardHeader>
                <CardContent>
                  <TicketQr bookingId={booking.id} waitsForGroup={checkInWaitsForGroup(experience)} />
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>Experience Details</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  <img 
                    src={normalizeImageUrl(experience.coverImageUrl) || "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?ixlib=rb-4.0.3&auto=format&fit=crop&w=600&h=200"} 
                    alt={experience.title}
                    className="w-full h-48 object-cover rounded-lg" 
                  />
                  
                  <div>
                    <h3 className="text-xl font-semibold text-gray-900 mb-2" data-testid="experience-title">
                      {experience.title}
                    </h3>
                    <p className="text-gray-600 text-sm">
                      {experience.shortDescription}
                    </p>
                  </div>

                  <Separator />

                  <div className="space-y-3 text-sm">
                    <div className="flex items-center" data-testid="location-info">
                      <MapPin className="h-4 w-4 mr-3 text-gray-400 flex-shrink-0" />
                      <span>{experience.location}</span>
                    </div>
                    <div className="flex items-center" data-testid="date-info">
                      <Calendar className="h-4 w-4 mr-3 text-gray-400 flex-shrink-0" />
                      <span>{formatDate(experience.startDate)}{experience.endDate && formatDate(experience.endDate) !== formatDate(experience.startDate) ? ` - ${formatDate(experience.endDate)}` : ""}</span>
                    </div>
                    <div className="flex items-center" data-testid="participants-info">
                      <Users className="h-4 w-4 mr-3 text-gray-400 flex-shrink-0" />
                      <span>{formatCapacityParticipantCount(experience.currentParticipants, experience.maxParticipants)}</span>
                    </div>
                    {testNote && (
                      <p className="text-sm text-amber-800" data-testid="text-booking-success-test">{testNote}</p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="space-y-6">
            <ParticipantReferralPerkCard
              experience={experience}
              context="post_checkout"
            />
            <Card className="border-primary/20 bg-primary/5">
              <CardHeader><CardTitle className="flex items-center gap-2"><Share2 className="h-5 w-5 text-primary"/>Invite the Squad</CardTitle></CardHeader>
              <CardContent><p className="mb-4 text-sm text-gray-600">Invite friends with your personal referral link. Their bookings are attributed to you automatically.</p><Link href={`/recruit?experience=${experience.id}${bookingId ? `&booking=${bookingId}` : ""}`}><Button className="w-full">Open My Share Kit</Button></Link></CardContent>
            </Card>
            <Card data-testid="payment-summary" className="border-green-200 bg-green-50/30">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-lg">
                  <CreditCard className="h-5 w-5 text-green-600" />
                  Payment Summary
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {booking?.ticketName && (
                  <div className="flex items-center gap-2 pb-2" data-testid="ticket-name">
                    <Ticket className="h-4 w-4 text-gray-500" />
                    <span className="text-sm text-gray-600">Ticket:</span>
                    <span className="font-medium text-gray-900">{booking.ticketName}</span>
                  </div>
                )}

                {/* The add-on with what it cost and where to collect it (58.3). */}
                {booking && orderAddons(booking as any).map((addon) => (
                  <div key={addon.name} className="flex items-center justify-between gap-2 pb-2 text-sm" data-testid="booking-addon-line">
                    <span className="text-gray-700">
                      {addon.name} × {addon.quantity}
                      {((experience as any)?.venue || experience?.location) && (
                        <span className="text-gray-500">, collect at {(experience as any)?.venue || experience?.location}</span>
                      )}
                    </span>
                    {addon.total > 0 && <span className="font-medium text-gray-900">{formatCurrency(addon.total, currency)}</span>}
                  </div>
                ))}

                {booking && hasOutstandingBalance ? (
                  <div className="space-y-3">
                    <div className="flex justify-between items-center" data-testid="full-price">
                      <span className="text-sm text-gray-600">Full Price</span>
                      <span className="font-medium text-gray-900">{formatCurrency(booking.totalPrice, currency)}</span>
                    </div>

                    <Separator />

                    <div className="flex justify-between items-center" data-testid="deposit-paid">
                      <span className="text-sm font-medium text-green-700">Deposit paid</span>
                      <span className="font-bold text-green-700 text-lg">{formatCurrency(booking.depositAmount, currency)}</span>
                    </div>

                    <div className="flex justify-between items-center" data-testid="remaining-balance">
                      <span className="text-sm font-medium text-amber-700">Remaining balance due</span>
                      <span className="font-bold text-amber-700 text-lg">{formatCurrency(booking.balanceAmount, currency)}</span>
                    </div>

                    {booking.balanceDueDate && (
                      <div className="flex items-center gap-2 text-sm bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="balance-due-date">
                        <Clock className="h-4 w-4 text-amber-600 flex-shrink-0" />
                        <span className="text-amber-800">
                          Balance of {formatCurrency(booking.balanceAmount, currency)} due by {formatDate(booking.balanceDueDate)}
                        </span>
                      </div>
                    )}
                  </div>
                ) : booking ? (
                  <div className="space-y-3">
                    <div className="flex justify-between items-center" data-testid="amount-paid">
                      <span className="text-sm font-medium text-green-700">Full price paid</span>
                      <span className="font-bold text-green-700 text-lg">{formatCurrency(booking.totalPrice, currency)}</span>
                    </div>
                    <div className="bg-green-100 border border-green-200 rounded-lg p-3" data-testid="no-balance">
                      <p className="text-sm text-green-800 font-medium">Your booking is fully paid. No remaining balance.</p>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-between items-center" data-testid="amount-paid">
                    <span className="text-sm font-medium text-green-700">Amount Paid</span>
                    <span className="font-bold text-green-700">{formatCurrency(experience.price, currency)}</span>
                  </div>
                )}
              </CardContent>
            </Card>

            {hasOutstandingBalance && booking && (
              <Card data-testid="balance-payment-section" className="border-amber-200 bg-amber-50/30">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Clock className="h-5 w-5 text-amber-600" />
                    Pay Remaining Balance
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {showPaymentForm && clientSecret ? (
                    <Elements stripe={stripePromise} options={{ clientSecret }} key={clientSecret}>
                      <BalancePaymentForm
                        bookingId={booking.id}
                        amount={parseFloat(booking.balanceAmount)}
                        currency={currency}
                        onSuccess={handleBalancePaymentSuccess}
                      />
                    </Elements>
                  ) : (
                    <div className="space-y-4">
                      <p className="text-sm text-gray-700">
                        You can pay your remaining balance of{" "}
                        <span className="font-bold text-amber-700">{formatCurrency(booking.balanceAmount, currency)}</span>{" "}
                        now to complete your booking.
                      </p>
                      <Button
                        onClick={handlePayBalance}
                        className="w-full bg-amber-600 hover:bg-amber-700 text-white"
                        data-testid="pay-balance-button"
                      >
                        <CreditCard className="h-4 w-4 mr-2" />
                        Pay Remaining Balance {formatCurrency(booking.balanceAmount, currency)}
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {experience.requireMinimumParticipants ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between">
                    <span>Group Progress</span>
                    <Badge variant="secondary" data-testid="badge-needs-people">
                      {needsPeopleLabel(experience.minimumParticipants ?? experience.mvgMin)}
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {/* The payment promise is said once, at the top of the page. */}
                  <MVGProgressWidget
                    experienceId={experience.id}
                    showTitle={false}
                    refreshInterval={30000}
                  />
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardHeader>
                  <CardTitle>What Happens Next</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3 text-sm text-gray-700">
                    {hasOutstandingBalance ? (
                      <>
                        <p>Your spot is secured with the deposit.</p>
                        <p>You will receive a confirmation email with your booking details.</p>
                        <p>The remaining balance must be paid before the due date.</p>
                        <p>You can pay the balance now using the button above, or we'll send you a reminder before it's due.</p>
                      </>
                    ) : (
                      <>
                        <p>Your booking is confirmed and fully paid.</p>
                        <p>You will receive a confirmation email with your booking details.</p>
                        <p>We'll send you updates as the event approaches.</p>
                        <p>Connect with other participants in the community hub.</p>
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            <div className="space-y-3">
              <Link href={`/experience/${experience.id}`}>
                <Button className="w-full" variant="outline">
                  View Experience Details
                </Button>
              </Link>
              <Link href="/my-bookings">
                <Button className="w-full" variant="outline">
                  View My Bookings
                </Button>
              </Link>
              <Link href="/">
                <Button className="w-full" variant="ghost">
                  <ArrowLeft className="w-4 h-4 mr-2" />
                  Back to Home
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
