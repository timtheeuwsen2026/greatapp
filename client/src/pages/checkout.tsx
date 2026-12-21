import AddonChoicePicker from "@/components/AddonChoicePicker";
import { groupPaymentPromise } from "@shared/groupCount";
import { slotHoldLine } from "@shared/venueOpenSlots";
import { getTicketAddons, parseAddonSelections, quoteAddonChoices, type AddonSelection, type BookingAddonItem } from "@shared/addonChoices";
import { useStripe, Elements, PaymentElement, useElements } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import { getStripePublishableKey } from '@/lib/stripeKey';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import Navigation from "@/components/navigation";
import MVGProgressWidget from "@/components/MVGProgressWidget";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { MapPin, Calendar, Users, Lock, Clock, Shield, AlertCircle, CheckCircle, Heart } from "lucide-react";
import { normalizeImageUrl, getBaseUrl } from "@/lib/utils";
import { getAttribution, clearAttribution } from "@/hooks/usePromoterAttribution";
import { ensurePostCheckoutReferral } from "@/lib/postCheckoutReferral";
import { formatGroupNumbers } from "@/lib/participantCounts";
import { SlotCheckoutTerms, SlotPayLocked, isSlotTerms, type SlotCheckoutTermsData } from "@/components/SlotCheckoutTerms";
import { slotPayBlockedLine } from "@shared/slotRefundPolicy";

type Experience = {
  id: string;
  title: string;
  shortDescription?: string;
  description: string;
  price: number;
  pricePerPerson?: number;
  depositAmount?: number;
  startDate: string;
  endDate: string;
  location: string;
  maxParticipants: number;
  currentParticipants: number;
  coverImageUrl?: string;
  requireMinimumParticipants?: boolean;
  minimumParticipants?: number;
  mvgDeadline?: string;
  escrowEnabled?: boolean;
  currency?: string;
  ticketSkus?: any[];
};

const formatCurrency = (amount: number | string | undefined | null, currency?: string | null) => {
  const numAmount = typeof amount === 'string' ? parseFloat(amount) : (amount || 0);
  if (!currency) {
    console.warn('[DataContract] Currency missing - using EUR for legacy data migration');
  }
  const currencyCode = (currency || 'EUR').toUpperCase();
  const symbols: Record<string, string> = {
    USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'C$', AUD: 'A$', CHF: 'CHF '
  };
  const symbol = symbols[currencyCode] || currencyCode + ' ';
  return `${symbol}${numAmount.toFixed(2)}`;
};

// Mirrors getStripeMinimumChargeMinorUnits in server/routes.ts. €0 is free-RSVP
// and always allowed; anything above it still has to clear Stripe's floor.
const STRIPE_MINIMUM_CHARGE: Record<string, number> = {
  eur: 0.5, usd: 0.5, gbp: 0.3, chf: 0.5, cad: 0.5, aud: 0.5, nzd: 0.5,
  dkk: 2.5, nok: 3, sek: 3, pln: 2, ron: 2, czk: 15, huf: 175,
};

const getMinimumChargeAmount = (currency: string): number =>
  STRIPE_MINIMUM_CHARGE[(currency || 'eur').toLowerCase()] ?? 0.5;

const stripePublishableKey = getStripePublishableKey();

const stripePromise = stripePublishableKey
  ? loadStripe(stripePublishableKey)
  : Promise.resolve(null);

const CheckoutForm = ({ experience, paymentInfo, paymentMode, payBlocked = false, slotHouseRules = false }: {
  experience: Experience;
  paymentMode: 'deposit' | 'full';
  /** A venue slot whose refund policy and house rules are not ticked (122.4): Pay stays off. */
  payBlocked?: boolean;
  /** The slot or its venue has house rules, so the tick covers them too. */
  slotHouseRules?: boolean;
  paymentInfo: {
    isMVGExperience: boolean;
    isDepositPayment: boolean;
    depositAmount: number;
    balanceAmount: number;
    fullPrice: number;
    mvgMin?: number;
    mvgDeadline?: string;
    ticketSkuId?: string;
    ticketName?: string;
    ticketQuantity: number;
    hasDeposit?: boolean;
    pricingMode?: 'fixed' | 'pwyw';
    suggestedPrice?: number | null;
    minPrice?: number;
    addonName?: string | null;
    addonUnitPrice?: number;
    addonQuantity?: number;
    addonTotal?: number;
    addonItems?: BookingAddonItem[];
    /** A paid open slot time with a minimum: the card is held, not charged (Tim, 11 Dec). */
    cardHold?: boolean;
  } | null;
}) => {
  const stripe = useStripe();
  const elements = useElements();
  const { toast } = useToast();
  const { user } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isDeposit = paymentMode === 'deposit' && (paymentInfo?.hasDeposit || paymentInfo?.isDepositPayment);
  const experienceFullPrice = paymentInfo?.fullPrice || experience.pricePerPerson || experience.price;
  const chargeAmount = isDeposit ? paymentInfo?.depositAmount || 0 : experienceFullPrice;
  
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements || payBlocked) {
      return;
    }

    setIsSubmitting(true);
    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: `${getBaseUrl()}/booking-success?experience=${experience.id}`,
        },
        redirect: "if_required",
      });

      if (error) {
        // Log the full Stripe error so misconfigurations (e.g. a publishable key
        // that doesn't match the PaymentIntent's account/mode) are visible in the
        // browser console instead of just a generic toast.
        console.error("[Stripe] confirmPayment error:", error);
        toast({
          title: "Payment Failed",
          description: error.message,
          variant: "destructive",
        });
        return;
      }

      if (paymentIntent && (paymentIntent.status === "requires_capture" || paymentIntent.status === "succeeded")) {
        try {
          const attribution = getAttribution();
          
          const response = await apiRequest("POST", "/api/bookings", {
            experienceId: experience.id,
            amount: experienceFullPrice,
            isEscrow: experience.requireMinimumParticipants,
            stripePaymentIntentId: paymentIntent.id,
            promoterId: attribution.promoterId,
            referralCode: attribution.referralCode,
            shareToken: attribution.shareToken,
            ticketSkuId: paymentInfo?.ticketSkuId,
            ticketQuantity: paymentInfo?.ticketQuantity || 1,
            addonQuantity: paymentInfo?.addonQuantity || 0,
            addonSelections: paymentInfo?.addonItems?.map(item => ({ id: item.id, quantity: item.quantity })),
            paymentType: paymentMode
          });
          
          clearAttribution();

          const data = await response.json();
          
          queryClient.invalidateQueries({ queryKey: ["/api/experiences"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants-with-skills"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "booking-stats"] });
          queryClient.invalidateQueries({ queryKey: ["/api/creator/experiences"] });
          
          toast({
            title: data.mvgResult?.action === "mvg_confirmed" ? "🎉 Group Complete!" : "Booking Confirmed!",
            // When the recovery path or the reconciler already created this
            // booking the server replies "Booking already exists for this
            // payment" — accurate internally, alarming to the buyer who just
            // paid. Their booking is fine either way, so say so.
            description: /already exists/i.test(data.message || "")
              ? "Your spot is secured."
              : data.message,
          });

          const bookingId = data.booking?.id || '';
          await ensurePostCheckoutReferral(experience.id, user?.id, bookingId).catch((error) => {
            console.warn("Referral link will be retried on the confirmation page", error);
          });
          const postPaymentPath = isDeposit
            ? `/recruit?experience=${experience.id}&booking=${bookingId}`
            : `/booking-success?experience=${experience.id}&booking=${bookingId}`;
          window.location.href = postPaymentPath;
        } catch (bookingError) {
          // The money is already captured. Hand the buyer to the confirmation
          // page's recovery loop (it rebuilds the booking from the
          // PaymentIntent, and the server-side reconciler backstops it) rather
          // than stranding a paid customer on the checkout with a toast.
          console.error("Booking creation failed after payment — entering recovery:", bookingError);
          const recovery = new URLSearchParams({
            experience: experience.id,
            payment_intent: paymentIntent.id,
            redirect_status: "succeeded",
          });
          if (paymentIntent.client_secret) {
            recovery.set("payment_intent_client_secret", paymentIntent.client_secret);
          }
          window.location.href = `/booking-success?${recovery.toString()}`;
        }
      } else if (paymentIntent && paymentIntent.status === "processing") {
        toast({
          title: "Payment Processing",
          description: "Your payment is being processed. You'll receive confirmation shortly.",
        });
        
        try {
          const attribution = getAttribution();
          
          const response = await apiRequest("POST", "/api/bookings", {
            experienceId: experience.id,
            amount: experienceFullPrice,
            isEscrow: experience.requireMinimumParticipants,
            stripePaymentIntentId: paymentIntent.id,
            promoterId: attribution.promoterId,
            referralCode: attribution.referralCode,
            shareToken: attribution.shareToken,
            ticketSkuId: paymentInfo?.ticketSkuId,
            ticketQuantity: paymentInfo?.ticketQuantity || 1,
            addonQuantity: paymentInfo?.addonQuantity || 0,
            addonSelections: paymentInfo?.addonItems?.map(item => ({ id: item.id, quantity: item.quantity })),
            paymentType: paymentMode
          });
          
          const processingData = await response.json();
          clearAttribution();

          queryClient.invalidateQueries({ queryKey: ["/api/experiences"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants-with-skills"] });
          queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "booking-stats"] });
          queryClient.invalidateQueries({ queryKey: ["/api/creator/experiences"] });

          const processingBookingId = processingData.booking?.id || '';
          await ensurePostCheckoutReferral(experience.id, user?.id, processingBookingId).catch((error) => {
            console.warn("Referral link will be retried on the confirmation page", error);
          });
          const processingPostPaymentPath = isDeposit
            ? `/recruit?experience=${experience.id}&booking=${processingBookingId}`
            : `/booking-success?experience=${experience.id}&booking=${processingBookingId}`;
          window.location.href = processingPostPaymentPath;
        } catch (bookingError) {
          // Same recovery as above: the payment is in flight with Stripe, so
          // let the confirmation page (and the reconciler) finish the booking.
          console.error("Failed to create booking for processing payment — entering recovery:", bookingError);
          const recovery = new URLSearchParams({
            experience: experience.id,
            payment_intent: paymentIntent.id,
            redirect_status: "succeeded",
          });
          if (paymentIntent.client_secret) {
            recovery.set("payment_intent_client_secret", paymentIntent.client_secret);
          }
          window.location.href = `/booking-success?${recovery.toString()}`;
        }
      }
    } catch (err: any) {
      console.error("[Stripe] unexpected checkout error:", err);
      toast({
        title: "Payment Error",
        description: err.message || "An unexpected error occurred",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const isMVG = paymentInfo?.isMVGExperience || experience.requireMinimumParticipants;

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <PaymentElement />
      
      {isDeposit && paymentInfo && (
        <div className="p-4 bg-blue-50 dark:bg-blue-950/30 rounded-lg border border-blue-200 dark:border-blue-800">
          <h4 className="font-medium text-sm mb-2 text-blue-900 dark:text-blue-100">Payment Breakdown</h4>
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-600 dark:text-gray-400">Total Price:</span>
              <span className="font-medium">{formatCurrency(paymentInfo.fullPrice, experience.currency)}</span>
            </div>
            <div className="flex justify-between text-blue-700 dark:text-blue-300">
              <span>Deposit Due Today:</span>
              <span className="font-bold">{formatCurrency(paymentInfo.depositAmount, experience.currency)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600 dark:text-gray-400">Balance (Due Later):</span>
              <span>{formatCurrency(paymentInfo.balanceAmount, experience.currency)}</span>
            </div>
          </div>
        </div>
      )}
      
      {payBlocked && (
        <p className="text-sm text-amber-700" data-testid="text-slot-pay-blocked">
          {slotPayBlockedLine(slotHouseRules)}
        </p>
      )}

      <Button
        type="submit"
        disabled={isSubmitting || payBlocked}
        className="w-full bg-gradient-to-br from-blue-600 to-purple-600 text-white font-semibold hover:from-blue-700 hover:to-purple-700 disabled:from-gray-300 disabled:to-gray-300 disabled:text-gray-500 disabled:opacity-100 transition-all shadow-md hover:shadow-lg"
        size="lg"
        data-testid="button-complete-booking"
      >
        {isSubmitting ? (
          <span className="flex items-center justify-center gap-2">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            Processing...
          </span>
        ) : !stripe ? (
          <span className="flex items-center justify-center gap-2">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            Loading payment...
          </span>
        ) : isDeposit
          ? `Deposit Due Today: ${formatCurrency(chargeAmount, experience.currency)}`
          : paymentInfo?.cardHold
            ? `Reserve — ${formatCurrency(chargeAmount, experience.currency)} held, not charged`
            : `Complete Booking — ${formatCurrency(chargeAmount, experience.currency)}`
        }
      </Button>
      
      {isMVG && isDeposit && (
        <div className="text-xs text-center text-gray-600 dark:text-gray-400 space-y-1">
          <div className="flex items-center justify-center space-x-1">
            <Shield className="h-3 w-3 text-green-600" />
            <span>{groupPaymentPromise(paymentInfo?.mvgMin ?? experience.minimumParticipants, paymentInfo?.mvgDeadline ?? experience.mvgDeadline)}</span>
          </div>
          <div>💳 Deposit: {formatCurrency(paymentInfo?.depositAmount || 0, experience.currency)} charged immediately</div>
          <div>✅ Balance ({formatCurrency(paymentInfo?.balanceAmount || 0, experience.currency)}) charged when event confirms</div>
        </div>
      )}
      
      {isMVG && !isDeposit && (
        <div className="text-xs text-center text-gray-600 dark:text-gray-400 space-y-1">
          <div className="flex items-center justify-center space-x-1" data-testid="text-group-payment-promise">
            <Shield className="h-3 w-3 text-green-600" />
            <span>
              {paymentInfo?.cardHold
                ? slotHoldLine(paymentInfo?.mvgMin ?? experience.minimumParticipants, paymentInfo?.mvgDeadline ?? experience.mvgDeadline)
                : groupPaymentPromise(paymentInfo?.mvgMin ?? experience.minimumParticipants, paymentInfo?.mvgDeadline ?? experience.mvgDeadline)}
            </span>
          </div>
        </div>
      )}
      
      {!isMVG && isDeposit && paymentInfo && (
        <div className="text-xs text-center text-gray-600 dark:text-gray-400 space-y-1">
          <div>💳 Deposit secures your spot immediately</div>
          <div>📅 Balance ({formatCurrency(paymentInfo.balanceAmount, experience.currency)}) payment due closer to event date</div>
        </div>
      )}
    </form>
  );
};

export default function Checkout() {
  const [, params] = useRoute("/checkout/:id");
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const [clientSecret, setClientSecret] = useState("");
  const [paymentIntentLoading, setPaymentIntentLoading] = useState(false);
  const [paymentInitError, setPaymentInitError] = useState<string | null>(null);
  const [freeRsvpInfo, setFreeRsvpInfo] = useState<{
    fullPrice: number;
    ticketSkuId?: string;
    ticketName?: string;
    ticketQuantity: number;
  } | null>(null);
  const [freeRsvpSubmitting, setFreeRsvpSubmitting] = useState(false);
  const [freeRsvpError, setFreeRsvpError] = useState<string | null>(null);
  const freeRsvpStartedRef = useRef(false);
  const [paymentInfo, setPaymentInfo] = useState<{
    isMVGExperience: boolean;
    isDepositPayment: boolean;
    depositAmount: number;
    balanceAmount: number;
    fullPrice: number;
    mvgMin?: number;
    mvgDeadline?: string;
    ticketSkuId?: string;
    ticketName?: string;
    ticketQuantity: number;
    hasDeposit?: boolean;
    pricingMode?: 'fixed' | 'pwyw';
    suggestedPrice?: number | null;
    minPrice?: number;
    addonName?: string | null;
    addonUnitPrice?: number;
    addonQuantity?: number;
    addonTotal?: number;
    addonItems?: BookingAddonItem[];
    cardHold?: boolean;
  } | null>(null);

  // ── PWYW state ─────────────────────────────────────────────────────────
  // pwywReady: ticket is PWYW and experience data loaded; show price input
  const [pwywReady, setPwywReady] = useState(false);
  const [pwywPrice, setPwywPrice] = useState<number>(0);
  const [pwywMin, setPwywMin] = useState<number>(0);
  const [pwywSubmitted, setPwywSubmitted] = useState(false);
  const experienceId = params?.id;

  const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const requestedTicketQuantity = Number(urlParams.get('quantity') || 1);
  const initialPaymentMode = urlParams.get('paymentMode') as 'deposit' | 'full' | null;

  // Ticket selection lives in state, not just the URL: plenty of entry points
  // (chat teaser, invite links, share kit, "complete checkout" fallbacks) link
  // straight to /checkout/:id with no ticketSkuId. When the event sells more
  // than one ticket type we ask here instead of failing the payment setup.
  const [ticketSkuId, setTicketSkuId] = useState<string | null>(() => urlParams.get('ticketSkuId'));
  const [ticketQuantity, setTicketQuantity] = useState<number>(
    Number.isInteger(requestedTicketQuantity) && requestedTicketQuantity > 0
      ? requestedTicketQuantity
      : 1,
  );
  // Combi-Ticket add-ons carried over from the event page. The server re-prices
  // and re-clamps this against the ticket, so it is a request, not a price.
  const requestedAddonQuantity = Number(urlParams.get('addonQuantity') || 0);
  const [addonQuantity, setAddonQuantity] = useState<number>(
    Number.isInteger(requestedAddonQuantity) && requestedAddonQuantity > 0
      ? requestedAddonQuantity
      : 0,
  );

  const [addonSelections, setAddonSelections] = useState<AddonSelection[]>(() => parseAddonSelections(urlParams.get("addons")));

  const [paymentMode, setPaymentMode] = useState<'deposit' | 'full'>(initialPaymentMode || 'deposit');

  // A shared discount link. The token travels from the event page and is worth
  // nothing on its own — the server looks up the link and works out what comes
  // off, and it is that answer the buyer is shown and charged.
  const discountToken = urlParams.get('discount') || null;
  const [discountTotal, setDiscountTotal] = useState(0);
  // Why the link the buyer arrived with is taking nothing off, when it is not.
  // Without it a refused link is silent: the price is simply the full one.
  const [discountNotice, setDiscountNotice] = useState<string | null>(null);

  const { data: experience, isLoading: experienceLoading } = useQuery<Experience>({
    queryKey: ["/api/experiences", experienceId],
    enabled: !!experienceId && isAuthenticated,
  });

  // A venue slot time (Tim, 122.4): its refund policy and house rules are
  // shown here, and the participant ticks a box before a payment is set up.
  // Any other event answers isSlot: false and nothing changes.
  const { data: slotTermsData, isLoading: slotTermsLoading } = useQuery<SlotCheckoutTermsData>({
    queryKey: ["/api/slot-checkout", experienceId],
    enabled: !!experienceId && isAuthenticated,
  });
  const slotTerms = isSlotTerms(slotTermsData) ? slotTermsData : null;
  const [slotAccepted, setSlotAccepted] = useState(false);
  // Read when the payment is set up, which can run from an effect.
  const slotAcceptedRef = useRef(false);

  // No separate booking count here (Tim, 8 Dec): booking-stats counted test
  // bookings too, so it said 3 where the group progress said 2. The group
  // progress and the event's own count are the one count.

  const createPaymentIntent = useCallback(async (
    mode: 'deposit' | 'full',
    userPrice?: number,
    addonOverride?: number,
    selectionsOverride?: AddonSelection[],
  ) => {
    if (!experience || !experienceId) return;
    const requestedAddons = addonOverride ?? addonQuantity;

    setPaymentIntentLoading(true);
    setPaymentInitError(null);
    try {
      // Attribution travels with the PaymentIntent so a redirect-based payment
      // method (iDEAL, Bancontact, full-page 3DS) can still be attributed even
      // if this tab never comes back.
      const attribution = getAttribution();
      const body: Record<string, any> = {
        amount: experience.pricePerPerson || experience.price,
        experienceId: experienceId,
        ticketSkuId: ticketSkuId || undefined,
        ticketQuantity,
        addonQuantity: requestedAddons,
        addonSelections: Array.isArray(((experience.ticketSkus as any[]) || []).find((sku: any, index: number) =>
          (sku.id || sku.sourceRoomId || `ticket-${index}`) === ticketSkuId || (!ticketSkuId && experience.ticketSkus?.length === 1))?.addons)
          ? selectionsOverride ?? addonSelections : undefined,
        paymentMode: mode,
        promoterId: attribution.promoterId,
        referralCode: attribution.referralCode,
        shareToken: attribution.shareToken,
      };
      if (discountToken) body.discountToken = discountToken;
      if (userPrice !== undefined) body.userPrice = userPrice;
      if (slotAcceptedRef.current) body.acceptSlotPolicy = true;

      const res = await apiRequest("POST", "/api/create-payment-intent", body);
      const data = await res.json();
      // What the server actually allowed, not what the link claimed. A link the
      // server refused simply takes nothing off, and nothing is shown.
      setDiscountTotal(Number(data.discountTotal) || 0);
      setDiscountNotice(typeof data.discountNotice === 'string' && data.discountNotice ? data.discountNotice : null);
      if (data.freeRsvp) {
        setFreeRsvpInfo({
          fullPrice: 0,
          ticketSkuId: data.ticketSkuId || ticketSkuId || undefined,
          ticketName: data.ticketName,
          ticketQuantity: data.ticketQuantity || ticketQuantity,
        });
        setPaymentInfo({
          isMVGExperience: data.isMVGExperience || false,
          isDepositPayment: false,
          depositAmount: 0,
          balanceAmount: 0,
          fullPrice: 0,
          mvgMin: data.mvgMin,
          mvgDeadline: data.mvgDeadline,
          ticketSkuId: data.ticketSkuId || ticketSkuId || undefined,
          ticketName: data.ticketName,
          ticketQuantity: data.ticketQuantity || ticketQuantity,
          hasDeposit: false,
          pricingMode: data.pricingMode || 'fixed',
          suggestedPrice: data.suggestedPrice ?? null,
          minPrice: data.minPrice ?? 0,
          addonName: data.addonName ?? null,
          addonUnitPrice: data.addonUnitPrice ?? 0,
          addonQuantity: data.addonQuantity ?? 0,
          addonTotal: data.addonTotal ?? 0,
          addonItems: data.addonItems,
        });
        setClientSecret("");
        return;
      }
      if (!stripePublishableKey) {
        throw new Error("Stripe checkout is not configured. Add VITE_STRIPE_PUBLIC_KEY and restart the app.");
      }
      if (!data.clientSecret) {
        throw new Error("Payment setup did not return a client secret.");
      }
      // Taking the add-on turns a free RSVP into a payment, so the free
      // confirmation screen must not stay up behind the Stripe form.
      setFreeRsvpInfo(null);
      setClientSecret(data.clientSecret);
      setPaymentInfo({
        isMVGExperience: data.isMVGExperience || false,
        isDepositPayment: data.isDepositPayment || false,
        depositAmount: data.depositAmount || 0,
        balanceAmount: data.balanceAmount || 0,
        fullPrice: data.fullPrice || experience.pricePerPerson || experience.price,
        mvgMin: data.mvgMin,
        mvgDeadline: data.mvgDeadline,
        ticketSkuId: data.ticketSkuId || ticketSkuId || undefined,
        ticketName: data.ticketName,
        ticketQuantity: data.ticketQuantity || ticketQuantity,
        hasDeposit: data.hasDeposit || false,
        pricingMode: data.pricingMode || 'fixed',
        suggestedPrice: data.suggestedPrice ?? null,
        minPrice: data.minPrice ?? 0,
        addonName: data.addonName ?? null,
        addonUnitPrice: data.addonUnitPrice ?? 0,
        addonQuantity: data.addonQuantity ?? 0,
        addonTotal: data.addonTotal ?? 0,
        addonItems: data.addonItems,
        cardHold: !!data.cardHold,
      });

      if (data.hasDeposit === false && mode === 'deposit') {
        setPaymentMode('full');
      }
    } catch (error: any) {
      // The server's own sentence ("This time is sold out. Pick another one."),
      // not "409: {...}" with the JSON around it.
      const message = readableError(error, "Failed to initialize payment. Please try again.");
      // A stale or missing ticket reference is recoverable — drop back to the
      // picker instead of dead-ending on "Select a ticket before checkout".
      if (/Selected ticket was not found|Select a ticket before checkout/i.test(message)) {
        setTicketSkuId(null);
        const url = new URL(window.location.href);
        url.searchParams.delete('ticketSkuId');
        window.history.replaceState({}, '', url.toString());
        return;
      }
      setPaymentInitError(message);
      toast({
        title: "Payment setup failed",
        description: message,
        variant: "destructive",
      });
    } finally {
      setPaymentIntentLoading(false);
    }
  }, [experience, experienceId, ticketSkuId, ticketQuantity, addonQuantity, addonSelections, toast]);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      toast({
        title: "Authentication Required",
        description: "Please sign in to complete your booking.",
        variant: "destructive",
      });
      // Send them to login, then bring them right back to this checkout afterwards.
      const returnTo = window.location.pathname + window.location.search;
      setTimeout(() => {
        window.location.href = `/login?returnTo=${encodeURIComponent(returnTo)}`;
      }, 1000);
      return;
    }

    if (experience && experienceId && !clientSecret && !pwywReady) {
      const ticketSkus: any[] = (experience as any).ticketSkus || [];

      // Several ticket types and none picked yet — show the picker instead of
      // asking the server to guess (it answers "Select a ticket before checkout").
      if (!ticketSkuId && ticketSkus.length > 1) return;
      // Whether this is a venue slot decides whether the payment waits for the tick.
      if (slotTermsLoading) return;

      // Check if the selected ticket is PWYW before auto-creating the PaymentIntent
      const selectedTicket = ticketSkuId
        ? ticketSkus.find((t: any, i: number) => (t.id || t.sourceRoomId || `ticket-${i}`) === ticketSkuId)
        : (ticketSkus.length === 1 ? ticketSkus[0] : null);

      if (selectedTicket?.pricingMode === 'pwyw') {
        const suggested = parseFloat(selectedTicket.suggestedPrice ?? selectedTicket.pricePerPerson ?? 0) || 0;
        const min = parseFloat(selectedTicket.minPrice ?? 0) || 0;
        setPwywMin(min);
        setPwywPrice(suggested);
        setPwywReady(true); // Show the price input UI — don't auto-create PI yet
      } else if (!slotTerms || slotAcceptedRef.current) {
        // A venue slot sets up its payment once the box is ticked.
        createPaymentIntent(paymentMode);
      }
    }
  }, [experience, experienceId, isAuthenticated, authLoading, toast, pwywReady, pwywSubmitted, ticketSkuId, slotTermsLoading, !!slotTerms]);

  /** The slot's tick box. The first tick sets up the payment; unticking turns Pay off again. */
  const handleSlotAccepted = (next: boolean) => {
    setSlotAccepted(next);
    slotAcceptedRef.current = next;
    if (next && experience && !clientSecret && !paymentIntentLoading && !freeRsvpInfo && !pwywReady) {
      createPaymentIntent(paymentMode);
    }
  };

  // Once PWYW user has submitted their price, create the PaymentIntent with it
  useEffect(() => {
    if (pwywSubmitted && experience && experienceId && !clientSecret) {
      createPaymentIntent(paymentMode, pwywPrice);
    }
  }, [pwywSubmitted]);

  const handlePaymentModeChange = useCallback(async (newMode: 'deposit' | 'full') => {
    if (newMode === paymentMode) return;
    
    setPaymentMode(newMode);
    
    const url = new URL(window.location.href);
    url.searchParams.set('paymentMode', newMode);
    window.history.replaceState({}, '', url.toString());
    
    setClientSecret("");
    // A PWYW buyer already chose their amount — re-send it, otherwise the server
    // falls back to the ticket's suggested price and silently rewrites the donation.
    await createPaymentIntent(newMode, pwywSubmitted ? pwywPrice : undefined);
  }, [paymentMode, createPaymentIntent, pwywSubmitted, pwywPrice]);

  const completeFreeRsvp = useCallback(async () => {
    if (!experience || !experienceId || freeRsvpSubmitting || freeRsvpStartedRef.current) return;

    freeRsvpStartedRef.current = true;
    setFreeRsvpSubmitting(true);
    setFreeRsvpError(null);
    try {
      const attribution = getAttribution();
      const response = await apiRequest("POST", "/api/bookings", {
        experienceId: experience.id,
        amount: 0,
        isEscrow: experience.requireMinimumParticipants,
        stripePaymentIntentId: null,
        promoterId: attribution.promoterId,
        referralCode: attribution.referralCode,
        shareToken: attribution.shareToken,
        ticketSkuId: freeRsvpInfo?.ticketSkuId,
        ticketQuantity: freeRsvpInfo?.ticketQuantity || ticketQuantity,
        paymentType: 'full',
        // A booking that is free because of a discount link has to name the
        // link: the server prices this request on its own, and without the token
        // it priced the ticket at the full amount while the buyer was told 100% off.
        discountToken: discountToken || undefined,
        // A venue slot (122.4): the tick given on this page.
        ...(slotAcceptedRef.current ? { acceptSlotPolicy: true } : {}),
      });
      const data = await response.json();
      clearAttribution();

      queryClient.invalidateQueries({ queryKey: ["/api/experiences"] });
      queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants"] });
      queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "participants-with-skills"] });
      queryClient.invalidateQueries({ queryKey: ["/api/experiences", experience.id, "booking-stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/creator/experiences"] });

      toast({
        title: "RSVP Confirmed!",
        description: data.message || "Your free RSVP is confirmed and community chat is unlocked.",
      });

      const bookingId = data.booking?.id || '';
      window.location.href = `/booking-success?experience=${experience.id}&booking=${bookingId}`;
    } catch (error: any) {
      setFreeRsvpError(error?.message || "Please try again.");
      toast({
        title: "RSVP failed",
        description: error?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setFreeRsvpSubmitting(false);
    }
  }, [
    experience,
    experienceId,
    freeRsvpInfo?.ticketSkuId,
    freeRsvpInfo?.ticketQuantity,
    freeRsvpSubmitting,
    ticketQuantity,
    discountToken,
    toast,
  ]);

  // Free RSVP: intentionally NOT auto-submitted so the user can see the bypass screen
  // and consciously click "Confirm RSVP" before we create the booking.

  if (authLoading || experienceLoading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <Card>
              <CardHeader>
                <Skeleton className="h-6 w-3/4" />
              </CardHeader>
              <CardContent>
                <Skeleton className="h-64 w-full" />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <Skeleton className="h-6 w-1/2" />
              </CardHeader>
              <CardContent>
                <Skeleton className="h-80 w-full" />
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  if (!experience) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <Card>
            <CardContent className="text-center py-12">
              <p className="text-gray-600">Experience not found.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (paymentInitError && !paymentIntentLoading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Card>
            <CardContent className="py-10 text-center">
              <AlertCircle className="mx-auto mb-4 h-10 w-10 text-red-600" />
              <h2 className="mb-2 text-xl font-semibold text-gray-900">Payment setup failed</h2>
              <p className="mb-6 text-sm text-gray-600">{paymentInitError}</p>
              <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
                <Button onClick={() => createPaymentIntent(paymentMode, pwywSubmitted ? pwywPrice : undefined)}>
                  Try Again
                </Button>
                <Button variant="outline" onClick={() => window.history.back()}>
                  Back
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const choiceTicket = ((experience.ticketSkus as any[]) || []).find((sku: any, index: number) =>
    (sku.id || sku.sourceRoomId || `ticket-${index}`) === ticketSkuId || (!ticketSkuId && experience.ticketSkus?.length === 1));
  const hasAddonChoices = Array.isArray(choiceTicket?.addons) && getTicketAddons(choiceTicket).length > 0;
  const choices = hasAddonChoices ? <AddonChoicePicker sku={choiceTicket} quantity={ticketQuantity} currency={experience.currency || "eur"}
    selections={addonSelections} disabled={paymentIntentLoading || freeRsvpSubmitting}
    onChange={items => { setAddonSelections(items); createPaymentIntent(paymentMode, pwywSubmitted ? pwywPrice : undefined, undefined, items); }} /> : null;

  if (freeRsvpInfo) {
    // The ticket may still offer a paid extra. Without this the buyer would be
    // sent straight past it into a free RSVP, which is exactly how add-ons
    // ended up unsellable in the first place.
    const offeredAddonName = paymentInfo?.addonName;
    const offeredAddonPrice = Number(paymentInfo?.addonUnitPrice || 0);
    const offersAddon = hasAddonChoices || (!!offeredAddonName && offeredAddonPrice > 0);
    const rsvpQuantity = freeRsvpInfo.ticketQuantity || ticketQuantity || 1;

    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Card>
            <CardContent className="py-10 text-center">
              <CheckCircle className="mx-auto mb-4 h-10 w-10 text-green-600" />
              <h2 className="mb-2 text-xl font-semibold text-gray-900">
                {offersAddon ? "Your RSVP is free" : "Free Event — No Payment Required"}
              </h2>
              <p className="mb-6 text-sm text-gray-600">
                {offersAddon
                  ? "Entry costs nothing. You can add an extra below, or confirm your RSVP as it is."
                  : "This ticket is €0.00, so Stripe checkout is bypassed entirely. Click below to confirm your RSVP and unlock the community chat."}
              </p>

              {hasAddonChoices && <div className="mb-6">{choices}</div>}
              {offersAddon && !hasAddonChoices && (
                <div
                  className="mb-6 rounded-lg border border-primary/30 bg-primary/5 p-4 text-left"
                  data-testid="free-rsvp-addon-offer"
                >
                  <p className="text-sm font-medium text-gray-900">
                    Add {offeredAddonName}?
                  </p>
                  <p className="mt-1 text-xs text-gray-600">
                    {formatCurrency(offeredAddonPrice, experience.currency)} each
                    {rsvpQuantity > 1 ? ` · ${rsvpQuantity} available for your booking` : ""}
                  </p>
                  <Button
                    variant="outline"
                    className="mt-3 w-full"
                    disabled={paymentIntentLoading || freeRsvpSubmitting}
                    onClick={() => createPaymentIntent(paymentMode, undefined, rsvpQuantity)}
                    data-testid="button-add-addon"
                  >
                    {paymentIntentLoading
                      ? "Loading…"
                      : `Add for ${formatCurrency(offeredAddonPrice * rsvpQuantity, experience.currency)}`}
                  </Button>
                </div>
              )}

              {freeRsvpError && (
                <p className="mb-4 text-sm text-red-600">{freeRsvpError}</p>
              )}
              <Button
                variant={offersAddon ? "ghost" : "default"}
                disabled={freeRsvpSubmitting || paymentIntentLoading}
                onClick={() => {
                  freeRsvpStartedRef.current = false;
                  completeFreeRsvp();
                }}
                data-testid="button-confirm-free-rsvp"
              >
                {freeRsvpSubmitting
                  ? "Confirming..."
                  : freeRsvpError
                    ? "Try Again"
                    : offersAddon ? "No thanks — just RSVP" : "Confirm RSVP"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // ── Ticket picker ─────────────────────────────────────────────────────
  // Reached whenever the event sells more than one ticket type and the link
  // that brought the buyer here carried no ticketSkuId.
  const availableTicketSkus: any[] = (experience as any).ticketSkus || [];
  if (!ticketSkuId && availableTicketSkus.length > 1) {
    const currency = experience.currency;
    const chooseTicket = (id: string, quantity: number) => {
      setTicketQuantity(quantity);
      setTicketSkuId(id);
      const url = new URL(window.location.href);
      url.searchParams.set('ticketSkuId', id);
      url.searchParams.set('quantity', String(quantity));
      window.history.replaceState({}, '', url.toString());
    };

    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Card>
            <CardHeader>
              <CardTitle>Choose your ticket</CardTitle>
              <p className="text-sm text-gray-500 mt-1">
                {experience.title} — pick a ticket type to continue to payment.
              </p>
            </CardHeader>
            <CardContent className="space-y-3">
              {availableTicketSkus.map((ticket: any, index: number) => {
                const id = ticket.id || ticket.sourceRoomId || `ticket-${index}`;
                const capacity = Number(ticket.ticketCapacity);
                const spotsLeft = Number.isFinite(capacity) ? capacity - (Number(ticket.soldCount) || 0) : null;
                const isSoldOut = spotsLeft !== null && spotsLeft <= 0;
                const maxQuantity = spotsLeft !== null ? Math.max(1, spotsLeft) : undefined;
                const quantity = Math.min(ticketQuantity, maxQuantity ?? ticketQuantity);
                const isPwyw = ticket.pricingMode === 'pwyw';

                return (
                  <div
                    key={id}
                    className={`rounded-lg border-2 p-4 ${isSoldOut ? 'border-gray-200 bg-gray-50 opacity-60' : 'border-gray-200 bg-white'}`}
                    data-testid={`checkout-ticket-option-${index}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-gray-900">{ticket.ticketName || ticket.name || `Ticket ${index + 1}`}</p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {isPwyw ? 'Pay what you want' : 'per person'}
                          {spotsLeft !== null && !isSoldOut && ` · ${spotsLeft} ${spotsLeft === 1 ? 'spot' : 'spots'} left`}
                          {isSoldOut && ' · Sold out'}
                        </p>
                      </div>
                      <span className="font-bold text-primary whitespace-nowrap">
                        {isPwyw
                          ? formatCurrency(ticket.suggestedPrice ?? ticket.minPrice ?? 0, currency) + '+'
                          : formatCurrency(ticket.pricePerPerson || 0, currency)}
                      </span>
                    </div>

                    {!isSoldOut && (
                      <div className="mt-3 flex items-center gap-3">
                        <Label htmlFor={`checkout-quantity-${index}`} className="text-sm text-gray-600">
                          Tickets
                        </Label>
                        <Input
                          id={`checkout-quantity-${index}`}
                          type="number"
                          min={1}
                          max={maxQuantity}
                          value={quantity}
                          onChange={(event) => {
                            const next = Math.max(1, Number.parseInt(event.target.value, 10) || 1);
                            setTicketQuantity(maxQuantity ? Math.min(maxQuantity, next) : next);
                          }}
                          className="w-24"
                          data-testid={`checkout-quantity-input-${index}`}
                        />
                        <Button
                          className="ml-auto"
                          onClick={() => chooseTicket(id, quantity)}
                          data-testid={`checkout-select-ticket-${index}`}
                        >
                          Select
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // ── PWYW price input screen ───────────────────────────────────────────
  if (pwywReady && !pwywSubmitted) {
    const currency = (experience as any).currency || 'EUR';
    const minimumCharge = getMinimumChargeAmount(currency);
    // A price of exactly 0 skips Stripe entirely, so only amounts that will
    // actually be charged have to clear the floor.
    const isUnchargeable = pwywPrice > 0 && pwywPrice < minimumCharge;
    // The amount is per person: the server charges it for everyone booked,
    // so the button says that total, never the price of one.
    const pwywPeople = Math.max(1, ticketQuantity);
    const pwywTotal = Math.round(pwywPrice * pwywPeople * 100) / 100;
    const handlePwywSubmit = () => {
      if (pwywPrice < pwywMin) {
        toast({
          title: "Price too low",
          description: `Minimum contribution is ${formatCurrency(pwywMin, currency)}`,
          variant: "destructive",
        });
        return;
      }
      if (isUnchargeable) {
        toast({
          title: "Amount too small to charge",
          description: `The smallest payment we can take is ${formatCurrency(minimumCharge, currency)}. Enter 0 to RSVP for free, or raise your amount.`,
          variant: "destructive",
        });
        return;
      }
      setPwywSubmitted(true);
    };
    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-lg mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Heart className="h-5 w-5 text-pink-500" />
                <CardTitle>Set Your Contribution</CardTitle>
              </div>
              <p className="text-sm text-gray-500 mt-1">
                {(experience as any).title} — pay what feels right to you.
              </p>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="pwyw-price">
                  {pwywPeople > 1 ? `Your price per person (${currency.toUpperCase()})` : `Your price (${currency.toUpperCase()})`}
                </Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 font-medium select-none">
                    {currency.toUpperCase() === 'EUR' ? '€' : currency.toUpperCase() === 'GBP' ? '£' : '$'}
                  </span>
                  <Input
                    id="pwyw-price"
                    type="number"
                    min={pwywMin}
                    step="0.50"
                    value={pwywPrice}
                    onChange={(e) => setPwywPrice(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="pl-8 text-lg font-semibold"
                    onWheel={(e) => (e.target as HTMLInputElement).blur()}
                  />
                </div>
                {pwywPeople > 1 && (
                  <p className="text-sm font-medium text-gray-900" data-testid="pwyw-total">
                    {pwywPeople} people × {formatCurrency(pwywPrice, currency)} = {formatCurrency(pwywTotal, currency)}
                  </p>
                )}
                {pwywMin > 0 && (
                  <p className="text-xs text-gray-500">
                    Minimum contribution: {formatCurrency(pwywMin, currency)}{pwywPeople > 1 ? " per person" : ""}
                  </p>
                )}
                {pwywMin === 0 && !isUnchargeable && (
                  <p className="text-xs text-gray-500">
                    You can enter €0 for free — any contribution helps {slotTerms ? "the venue" : "the organiser"}!
                  </p>
                )}
                {isUnchargeable && (
                  <p className="text-xs text-red-600">
                    Enter 0 to RSVP for free, or {formatCurrency(minimumCharge, currency)} or more —
                    amounts in between are too small for card payments.
                  </p>
                )}
              </div>

              <div className="flex gap-2 flex-wrap">
                {[0, pwywMin, ...(pwywMin > 0 ? [pwywMin * 2] : [3, 5, 10])].filter((v, i, a) => a.indexOf(v) === i).map(v => (
                  <Button
                    key={v}
                    variant={pwywPrice === v ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setPwywPrice(v)}
                  >
                    {v === 0 ? 'Free' : formatCurrency(v, currency)}
                  </Button>
                ))}
              </div>

              {slotTerms && (
                <SlotCheckoutTerms terms={slotTerms} accepted={slotAccepted} onAcceptedChange={handleSlotAccepted} />
              )}

              <Button
                className="w-full"
                onClick={handlePwywSubmit}
                disabled={pwywPrice < pwywMin || isUnchargeable || (!!slotTerms && !slotAccepted)}
              >
                {pwywPrice === 0 && pwywMin === 0
                  ? 'Confirm Free RSVP'
                  : `Continue — Pay ${formatCurrency(pwywTotal, currency)}`}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // A venue slot shows its booking page, policy and tick box before any
  // payment exists; the payment form follows the tick.
  const awaitingSlotTick = !!slotTerms && !clientSecret && !freeRsvpInfo;
  if (!awaitingSlotTick && (!clientSecret || paymentIntentLoading)) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navigation />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex items-center justify-center h-64">
            <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full" />
          </div>
        </div>
      </div>
    );
  }

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-US", { 
      weekday: "long",
      year: "numeric", 
      month: "long", 
      day: "numeric" 
    });
  };

  const depositAvailable = paymentInfo?.hasDeposit && paymentInfo.depositAmount > 0;
  const isDepositMode = paymentMode === 'deposit' && depositAvailable;
  const summaryQuantity = paymentInfo?.ticketQuantity || ticketQuantity;
  // A venue slot sets up its payment, and with it the server's price, only
  // once the box is ticked (122.4). Until then the summary works the total
  // out the same way: the great price (pay what you want: the amount given)
  // for each person and the add-ons chosen, so two people never read as the
  // price of one.
  const slotEstimate = (() => {
    if (paymentInfo || !slotTerms) return null;
    const perPerson = slotTerms.pricingMode === "fixed" ? slotTerms.price : pwywSubmitted ? pwywPrice : null;
    if (perPerson === null) return null;
    const sku = ((experience.ticketSkus as any[]) || []).find((entry: any) => entry?.id === (ticketSkuId || "slot")) ?? null;
    let addonItems: BookingAddonItem[] = [];
    try {
      addonItems = quoteAddonChoices(sku, addonSelections, summaryQuantity);
    } catch {
      addonItems = [];
    }
    const addons = addonItems.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    return {
      ticketName: (sku?.ticketName as string | undefined) ?? null,
      addonItems,
      fullPrice: Math.round((perPerson * summaryQuantity + addons) * 100) / 100,
    };
  })();
  const summaryInfo = paymentInfo ?? slotEstimate;
  // One ticket with no add-on, discount or deposit: the summary is one line.
  const oneLineTicket = summaryQuantity === 1
    && !summaryInfo?.addonItems?.length
    && !((paymentInfo?.addonQuantity ?? 0) > 0)
    && discountTotal <= 0
    && !depositAvailable;

  return (
    <div className="min-h-screen bg-gray-50">
      <Navigation />
      
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold text-gray-900 mb-4">Complete Your Booking</h1>
          <p className="text-xl text-gray-600">You're almost there!</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <Card>
            <CardHeader>
              <CardTitle>Booking Summary</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {choices}
                <img 
                  src={normalizeImageUrl(experience.coverImageUrl) || "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?ixlib=rb-4.0.3&auto=format&fit=crop&w=600&h=200"} 
                  alt={experience.title}
                  className="w-full h-48 object-cover rounded-lg" 
                />
                
                <div>
                  <h3 className="text-xl font-semibold text-gray-900 mb-2">
                    {experience.title}
                  </h3>
                  <p className="text-gray-600 text-sm">
                    {experience.shortDescription}
                  </p>
                </div>

                <Separator />

                <div className="space-y-3 text-sm">
                  <div className="flex items-center">
                    <MapPin className="h-4 w-4 mr-3 text-gray-400" />
                    <span>{experience.location}</span>
                  </div>
                  <div className="flex items-center" data-testid="checkout-date">
                    <Calendar className="h-4 w-4 mr-3 text-gray-400" />
                    {/* A one-day event shows its date once (Tim, 8 Dec). */}
                    <span>
                      {!experience.endDate || formatDate(experience.endDate) === formatDate(experience.startDate)
                        ? formatDate(experience.startDate)
                        : `${formatDate(experience.startDate)} - ${formatDate(experience.endDate)}`}
                    </span>
                  </div>
                  {/* One count, said once (Tim, 8 Dec: "3 / 80 participants"
                      beside "2 of 10 joined"). How many joined is in the group
                      progress below; this line says what the numbers are. */}
                  <div className="flex items-center" data-testid="checkout-group-numbers">
                    <Users className="h-4 w-4 mr-3 text-gray-400" />
                    <span>
                      {formatGroupNumbers(experience)}
                    </span>
                  </div>
                </div>

                <Separator />

                {experience.requireMinimumParticipants && (
                  <MVGProgressWidget 
                    experienceId={experience.id}
                    showTitle={true}
                    refreshInterval={30000}
                  />
                )}

                {experience.requireMinimumParticipants && <Separator />}

                <div className="space-y-3">
                  {/* One ticket, nothing on top: one line, "1 × Ticket · €12"
                      (Tim, 8 Dec), instead of Ticket, Quantity, Full price
                      and Total saying the same price four ways. */}
                  {oneLineTicket ? (
                    <p className="text-lg font-semibold text-gray-900" data-testid="summary-one-ticket">
                      1 × {summaryInfo?.ticketName || "Ticket"} · {formatCurrency(summaryInfo?.fullPrice || experience.pricePerPerson || experience.price, experience.currency)}
                    </p>
                  ) : (
                  <>
                  {summaryInfo?.ticketName && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-gray-600">Ticket</span>
                      <span className="font-medium text-gray-900">{summaryInfo.ticketName}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-gray-600">Quantity</span>
                    <span className="font-medium text-gray-900">
                      {summaryQuantity}
                    </span>
                  </div>
                  </>
                  )}

                  {/* The add-on shows on its own line: a €0 RSVP with a €5.50
                      coffee must not read as a €5.50 ticket. */}
                  {!!summaryInfo?.addonItems?.length && summaryInfo.addonItems.map(item => (
                    <div className="flex justify-between text-sm" key={item.id} data-testid={`checkout-addon-line-${item.id}`}>
                      <span>{item.name} × {item.quantity}</span><span>{formatCurrency(item.total, experience.currency)}</span>
                    </div>
                  ))}
                  {!paymentInfo?.addonItems?.length && !!paymentInfo?.addonQuantity && paymentInfo.addonQuantity > 0 && (
                    <div className="flex justify-between items-center" data-testid="summary-addon-line">
                      <span className="text-sm text-gray-600">
                        {paymentInfo.addonName || "Add-on"}
                        {paymentInfo.addonQuantity > 1 ? ` × ${paymentInfo.addonQuantity}` : ""}
                      </span>
                      <span className="font-medium">
                        {formatCurrency(paymentInfo.addonTotal || 0, experience.currency)}
                      </span>
                    </div>
                  )}

                  {/* The saving on its own line. A price that is simply lower
                      than the one on the event page reads as a mistake; this
                      says why it is lower, and it only ever shows a figure the
                      server actually applied. */}
                  {discountNotice && discountTotal === 0 && (
                    <p
                      className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                      role="status"
                      data-testid="notice-discount-refused"
                    >
                      Your discount link isn&apos;t applied: {discountNotice}
                    </p>
                  )}

                  {discountTotal > 0 && (
                    <div
                      className="flex justify-between items-center text-emerald-700 dark:text-emerald-300"
                      data-testid="summary-discount-line"
                    >
                      <span className="text-sm font-medium">Discount link applied</span>
                      <span className="font-medium">
                        −{formatCurrency(discountTotal, experience.currency)}
                      </span>
                    </div>
                  )}

                  {!oneLineTicket && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-gray-600">Full Price</span>
                    <span className="font-medium">{formatCurrency(summaryInfo?.fullPrice || experience.price, experience.currency)}</span>
                  </div>
                  )}

                  {depositAvailable && (
                    <>
                      <div className="flex justify-between items-center text-blue-700 dark:text-blue-300">
                        <span className="text-sm font-medium">Deposit Due Today</span>
                        <span className="font-bold">{formatCurrency(paymentInfo!.depositAmount, experience.currency)}</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-gray-600">Remaining Balance</span>
                        <span className="font-medium">{formatCurrency(paymentInfo!.balanceAmount, experience.currency)}</span>
                      </div>
                    </>
                  )}
                  
                  {/* What happens to the money if the group does not form is
                      said once, beside the pay button (Tim, 8 Dec). */}

                  {depositAvailable && (
                    <div className="space-y-2 pt-2">
                      <p className="text-sm font-medium text-gray-700">Payment Option</p>
                      <div className="grid grid-cols-1 gap-2">
                        <div
                          data-testid="payment-mode-deposit"
                          onClick={() => handlePaymentModeChange('deposit')}
                          className={`cursor-pointer rounded-lg p-3 border-2 transition-colors ${
                            paymentMode === 'deposit'
                              ? 'border-purple-600 bg-purple-50'
                              : 'border-gray-200 bg-white'
                          }`}
                        >
                          <div className="flex justify-between items-center">
                            <div>
                              <p className="font-medium text-sm">Pay Deposit</p>
                              <p className="text-xs text-gray-500">Remaining balance due later</p>
                            </div>
                            <span className="font-bold text-sm">{formatCurrency(paymentInfo!.depositAmount, experience.currency)}</span>
                          </div>
                        </div>
                        <div
                          data-testid="payment-mode-full"
                          onClick={() => handlePaymentModeChange('full')}
                          className={`cursor-pointer rounded-lg p-3 border-2 transition-colors ${
                            paymentMode === 'full'
                              ? 'border-purple-600 bg-purple-50'
                              : 'border-gray-200 bg-white'
                          }`}
                        >
                          <div className="flex justify-between items-center">
                            <div>
                              <p className="font-medium text-sm">Pay Full Amount</p>
                              <p className="text-xs text-gray-500">No balance remaining</p>
                            </div>
                            <span className="font-bold text-sm">{formatCurrency(paymentInfo!.fullPrice, experience.currency)}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                  
                  {!oneLineTicket && (
                  <div className="flex justify-between items-center text-lg font-semibold border-t pt-3">
                    <span>{isDepositMode ? 'Due Today' : 'Total'}</span>
                    <span>{formatCurrency(
                      isDepositMode ? paymentInfo!.depositAmount : (summaryInfo?.fullPrice || experience.pricePerPerson || experience.price),
                      experience.currency
                    )}</span>
                  </div>
                  )}
                </div>

                <div className="text-xs text-gray-500">
                  {/* A venue slot says its own refund policy beside Pay; no generic promise here. */}
                  {slotTerms || (experience.requireMinimumParticipants && experience.escrowEnabled) ? (
                    <p>• Secure payment processing with Stripe</p>
                  ) : (
                    <>
                      <p>• Free cancellation up to 24 hours before the experience</p>
                      <p>• Secure payment processing with Stripe</p>
                      <p>• Instant booking confirmation</p>
                    </>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payment Details</CardTitle>
            </CardHeader>
            <CardContent>
              {slotTerms && (
                <div className="mb-4">
                  <SlotCheckoutTerms
                    terms={slotTerms}
                    accepted={slotAccepted}
                    onAcceptedChange={handleSlotAccepted}
                    disabled={paymentIntentLoading}
                  />
                </div>
              )}
              {clientSecret ? (
                <Elements stripe={stripePromise} options={{ clientSecret }} key={clientSecret}>
                  <CheckoutForm
                    experience={experience}
                    paymentInfo={paymentInfo}
                    paymentMode={paymentMode}
                    payBlocked={!!slotTerms && !slotAccepted}
                    slotHouseRules={!!slotTerms?.houseRules}
                  />
                </Elements>
              ) : (
                <SlotPayLocked loading={paymentIntentLoading} houseRules={!!slotTerms?.houseRules} />
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
