import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import PartnerToolingGate from "@/components/PartnerToolingGate";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useVenueAuth } from "@/hooks/useRoleAuth";
import { Button } from "@/components/ui/button";
import MyOpenPostings from "@/components/MyOpenPostings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import {
  VenueShell,
  VENUE_DASHBOARD_PATH,
  VENUE_DEALS_FILTERS,
  resolveVenueTab,
} from "@/components/dashboard/VenueShell";
import VenueSales from "@/components/VenueSales";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Plus,
  MapPin,
  Calendar,
  Users,
  DollarSign,
  Edit,
  Eye,
  Trash2,
  Clock,
  CheckCircle,
  XCircle,
  Building,
  Search,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  Send,
  Handshake,
  Megaphone,
  ExternalLink,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { isUnauthorizedError } from "@/lib/authUtils";
import { getVenueImage } from "@/lib/utils";
import ProtectedRoute from "@/components/ProtectedRoute";
import { VenueAvailabilityManager } from "@/components/VenueAvailabilityManager";
import { DigitalHandshakeContract } from "@/components/DigitalHandshakeContract";
import { VenueFlashDeals } from "@/components/VenueFlashDeals";
import { VenueOpenSlots } from "@/components/VenueOpenSlots";
import { VenueIcalSync } from "@/components/VenueIcalSync";
import {
  COUNTER_SENT_STATUS_LABEL,
  isCounterAwaitingCreator,
} from "@/lib/venueOfferStatus";
import {
  getVenueDealOptions,
  getVenueDealSelectionError,
  getVenueDealTermsKey,
  getVenueDealLabel,
  dealCurrencySymbol as venueCurrencySymbol,
  isVenueDealSelectable,
} from "@shared/venueDealModels";
import { isSingleDayExperience } from "@shared/depositRules";

// Every amount in euro, sign in front (Tim, Nov 2026).
const euro = (value: unknown) => `€${(Number(value) || 0).toFixed(2)}`;

type VenueOfferForm = {
  venueId: string;
  model: string;
  fixedFee: string;
  perHeadAmount: string;
  perRoomPerNight: string;
  minimumSpend: string;
  revenueSharePct: string;
  accessFee: string;
  /** Barter Deal: what each side supplies, in words (point 57). */
  barterTerms: string;
  message: string;
};

// The model is left blank on purpose. Defaulting it to access_only pinned a
// deal that a multi-day event never offers, which pushed a fifth, invalid
// option into the dropdown; VenueDealFields picks the first valid one instead.
const emptyVenueOfferForm = (): VenueOfferForm => ({
  venueId: "",
  model: "",
  fixedFee: "",
  perHeadAmount: "",
  perRoomPerNight: "",
  minimumSpend: "",
  revenueSharePct: "",
  accessFee: "",
  barterTerms: "",
  message: "",
});

function venueOfferFormFromContract(contract: any, venueId: string): VenueOfferForm {
  const terms = contract?.terms || {};
  return {
    ...emptyVenueOfferForm(),
    venueId,
    model: contract?.model || "",
    fixedFee: terms.fixedFee != null ? String(terms.fixedFee) : "",
    perHeadAmount: terms.perHeadAmount != null ? String(terms.perHeadAmount) : "",
    perRoomPerNight: terms.perRoomPerNight != null ? String(terms.perRoomPerNight) : "",
    minimumSpend: terms.minimumSpend != null ? String(terms.minimumSpend) : "",
    revenueSharePct: terms.revenueSharePct != null ? String(terms.revenueSharePct) : "",
    accessFee: terms.accessFee != null ? String(terms.accessFee) : "",
    barterTerms: typeof terms.barterTerms === "string" && terms.barterTerms !== "0" ? terms.barterTerms : "",
  };
}

function formatEventDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

// Nights the space is held. Turns the creator's per-night rate into a real figure.
function nightsBetween(start: string | Date | null | undefined, end: string | Date | null | undefined): number {
  if (!start) return 0;
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : startDate;
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return 0;
  return Math.max(0, Math.round((endDate.getTime() - startDate.getTime()) / 86400000));
}

// How long the space is committed for — the thing a venue is really agreeing to.
function describeEventDuration(start: string | Date | null | undefined, end: string | Date | null | undefined): string {
  if (!start) return "—";
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : startDate;
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return "—";

  const days = Math.round((endDate.getTime() - startDate.getTime()) / 86400000);
  if (days <= 0) return "Single day";
  return `${days} night${days === 1 ? "" : "s"} (${days + 1} days)`;
}

// Each model keeps its number under its own terms key; the vocabulary owns
// that mapping so the venue's counter-offer stores what the creator's builder
// and the payout engine expect to read.
const OFFER_FIELD_BY_TERMS_KEY: Record<string, keyof VenueOfferForm> = {
  revenueSharePct: "revenueSharePct",
  perHeadAmount: "perHeadAmount",
  perRoomPerNight: "perRoomPerNight",
  minimumSpend: "minimumSpend",
  accessFee: "accessFee",
  fixedFee: "fixedFee",
};

function venueOfferTerms(form: VenueOfferForm): Record<string, number | string> {
  const termsKey = getVenueDealTermsKey(form.model);
  if (!termsKey) return {};
  // Barter has words, not an amount. This used to send the number 0, which
  // the organiser then read as the venue's terms.
  if (termsKey === "barterTerms") return { barterTerms: form.barterTerms.trim() };
  const field = OFFER_FIELD_BY_TERMS_KEY[termsKey];
  return { [termsKey]: Number(form[field] || 0) };
}

function isVenueOfferFormValid(form: VenueOfferForm, allowUntracked = false): boolean {
  const termsKey = getVenueDealTermsKey(form.model);
  if (!termsKey) return false;
  if (termsKey === "barterTerms") return true;
  const value = Number(form[OFFER_FIELD_BY_TERMS_KEY[termsKey]] || 0);
  return getVenueDealSelectionError(form.model, value, allowUntracked) === null;
}

/**
 * Money in the currency it was actually taken in.
 *
 * The ledger cards printed a literal "$" in front of every figure, so a venue
 * on a EUR event read "8 dollars" for what was 8 euros.
 */
function formatVenueMoney(amount: number | null | undefined, currency?: string | null): string {
  const value = Number(amount);
  const safe = Number.isFinite(value) ? value : 0;
  const code = String(currency || "EUR").toUpperCase();
  const symbol = ({ USD: "$", EUR: "€", GBP: "£" } as Record<string, string>)[code] || `${code} `;
  return `${symbol}${safe.toFixed(2)}`;
}

function VenueDealFields({ form, setForm, currency, isDaytime, allowUntracked = false }: {
  form: VenueOfferForm;
  setForm: any;
  currency?: string;
  isDaytime: boolean;
  /** The event's admin unlock for the untracked manual agreement. */
  allowUntracked?: boolean;
}) {
  const currencyCode = String(currency || "EUR").toUpperCase();
  const symbol = ({ USD: "$", EUR: "€", GBP: "£" } as Record<string, string>)[currencyCode] || currencyCode;
  // The same list the creator saw for this event length — a counter-offer can
  // only ever be made in the vocabulary the deal was proposed in.
  const options = getVenueDealOptions({
    isDaytime,
    surface: "venue",
    currencySymbol: symbol,
    currentValue: form.model,
    allowUntracked,
  });
  const selected = options.find((option) => option.value === form.model);
  const field = selected?.termsKey ? OFFER_FIELD_BY_TERMS_KEY[selected.termsKey] : null;

  // Opening the modal with nothing chosen — or with a deal that does not apply
  // to this event's length — lands on the first deal the creator could have
  // proposed, rather than showing an empty trigger.
  const firstOption = options[0]?.value;
  useEffect(() => {
    if (!selected && firstOption) {
      setForm((current: VenueOfferForm) => ({ ...current, model: firstOption }));
    }
  }, [selected, firstOption, setForm]);

  return (
    <>
      <div>
        <Label>Commercial Model</Label>
        <Select value={form.model} onValueChange={(model) => setForm((current: VenueOfferForm) => ({ ...current, model }))}>
          <SelectTrigger data-testid="select-venue-offer-model"><SelectValue /></SelectTrigger>
          <SelectContent>
            {options.filter((option) => !option.untracked).map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
            {options.some((option) => option.untracked) && (
              <SelectGroup>
                <SelectSeparator />
                <SelectLabel className="text-[11px] font-medium uppercase tracking-wide text-amber-700">
                  Exception — the app cannot track this
                </SelectLabel>
                {options.filter((option) => option.untracked).map((option) => (
                  <SelectItem key={option.value} value={option.value} className="text-amber-800">
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        {selected?.untracked ? (
          <p className="mt-1 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
            {selected.description} Use this only when there is no way to take the
            money through the app.
          </p>
        ) : (
          selected && <p className="mt-1 text-xs text-gray-500">{selected.description}</p>
        )}
      </div>

      {selected?.termsKey === "barterTerms" && (
        <div>
          <Label>What each side supplies and gets</Label>
          <Textarea
            rows={4}
            maxLength={2000}
            placeholder="For example: we give 50 runners a free coffee after the run, you mention us in two stories."
            value={form.barterTerms}
            onChange={(event) => setForm((current: VenueOfferForm) => ({ ...current, barterTerms: event.target.value }))}
            data-testid="input-venue-offer-barter"
          />
          <p className="mt-1 text-xs text-gray-500">Add-ons are always paid to you at your own price, also on a barter deal.</p>
        </div>
      )}

      {selected && field && (
        <div>
          <Label>{selected.valueKind === "none" ? `${selected.valueLabel} (optional)` : selected.valueLabel}</Label>
          <Input
            type="number"
            min={selected.valueKind === "none" ? "0" : "0.01"}
            max={selected.valueKind === "percent" ? "100" : undefined}
            step={selected.valueKind === "percent" ? "1" : "0.01"}
            value={form[field] as string}
            onChange={(event) => setForm((current: VenueOfferForm) => ({ ...current, [field]: event.target.value }))}
            data-testid="input-venue-offer-value"
          />
        </div>
      )}
    </>
  );
}

// ── Venue payouts: Stripe Connect ───────────────────────────────────────────
// A venue is paid into its own connected account, so each space gets its own
// card. Status is read live from Stripe rather than from a cached flag, which is
// what kept the creator dashboard showing "not connected" after a missed webhook.
type VenueConnectStatus = {
  venueId: string;
  venueName: string;
  connected: boolean;
  status: "not_connected" | "incomplete" | "pending" | "verified";
  accountId?: string;
  requirementsDue?: string[];
};

const VENUE_PAYOUT_VIEW: Record<VenueConnectStatus["status"], {
  badgeClass: string;
  badgeLabel: string;
  title: string;
  body: string;
  cta: string;
}> = {
  not_connected: {
    badgeClass: "bg-gray-200 text-gray-800",
    badgeLabel: "Not connected",
    title: "Connect this space to get paid",
    body: "Your share of ticket sales, fixed fees and rental income is sent straight to your own Stripe account. Connecting takes about 2 minutes.",
    cta: "Connect Stripe account",
  },
  incomplete: {
    badgeClass: "bg-amber-100 text-amber-800",
    badgeLabel: "Setup unfinished",
    title: "Finish setting up your payouts",
    body: "Stripe onboarding was started but never completed, so we cannot send this venue's earnings yet.",
    cta: "Finish Stripe setup",
  },
  pending: {
    badgeClass: "bg-blue-100 text-blue-800",
    badgeLabel: "Verifying",
    title: "Stripe is verifying your details",
    body: "Your information is submitted and under review by Stripe. This usually clears quickly — add any missing details if prompted.",
    cta: "Update details",
  },
  verified: {
    badgeClass: "bg-green-100 text-green-800",
    badgeLabel: "Connected & ready",
    title: "This space is ready to receive payouts",
    body: "Stripe is verified and payouts are enabled. Earnings are released 24 hours after each event ends.",
    cta: "Open Stripe dashboard",
  },
};

function VenuePayoutCard({ venue }: { venue: VenueConnectStatus }) {
  const { toast } = useToast();

  const connect = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/venue/stripe/connect-url", {
        venueId: venue.venueId,
        returnPath: "/venue-dashboard?tab=money",
      });
      return res.json();
    },
    onSuccess: (data: { url?: string }) => {
      if (data?.url) window.location.href = data.url;
    },
    onError: (error: any) =>
      toast({ title: "Couldn't open Stripe", description: readableError(error), variant: "destructive" }),
  });

  const openDashboard = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/venue/stripe/dashboard-link", { venueId: venue.venueId });
      return res.json();
    },
    onSuccess: (data: { url?: string }) => {
      if (data?.url) window.open(data.url, "_blank", "noopener");
    },
    onError: (error: any) =>
      toast({ title: "Couldn't open Stripe dashboard", description: readableError(error), variant: "destructive" }),
  });

  const view = VENUE_PAYOUT_VIEW[venue.status];
  const isVerified = venue.status === "verified";
  const busy = connect.isPending || openDashboard.isPending;

  const icon = isVerified
    ? <CheckCircle className="w-6 h-6 text-green-600" />
    : venue.status === "pending"
      ? <Clock className="w-6 h-6 text-blue-600" />
      : venue.status === "incomplete"
        ? <AlertCircle className="w-6 h-6 text-amber-600" />
        : <DollarSign className="w-6 h-6 text-purple-600" />;

  return (
    <Card
      className="border-purple-200 bg-purple-50/60 dark:bg-purple-950/30 dark:border-purple-800"
      data-testid={`card-venue-stripe-connect-${venue.venueId}`}
    >
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            {icon}
            {venue.venueName}
          </CardTitle>
          <Badge className={view.badgeClass} data-testid={`badge-venue-stripe-${venue.venueId}`}>
            {view.badgeLabel}
          </Badge>
        </div>
        <CardDescription>{view.title}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600 dark:text-gray-300">{view.body}</p>

        {!isVerified && (venue.requirementsDue?.length ?? 0) > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-200">
            Stripe still needs: {venue.requirementsDue!.map((r) => r.replace(/[._]/g, " ")).join(", ")}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => (isVerified ? openDashboard.mutate() : connect.mutate())}
            disabled={busy}
            data-testid={`button-venue-stripe-connect-${venue.venueId}`}
          >
            {busy ? "Opening…" : view.cta}
          </Button>
          {isVerified && (
            <Button variant="outline" onClick={() => connect.mutate()} disabled={busy}>
              Update bank details
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function VenuePayoutsTab() {
  const { data: statuses = [], isLoading } = useQuery<VenueConnectStatus[]>({
    queryKey: ["/api/venue/stripe/connect-status"],
  });

  if (isLoading) {
    return <p className="text-sm text-gray-500">Checking your payout accounts…</p>;
  }

  if (statuses.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <Building className="mx-auto mb-4 h-12 w-12 text-gray-400" />
          <h3 className="text-lg font-semibold">No spaces yet</h3>
          <p className="mt-2 text-sm text-gray-600">
            Add a venue first — payouts are connected per space.
          </p>
        </CardContent>
      </Card>
    );
  }

  const unconnected = statuses.filter((venue) => venue.status !== "verified");

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">Payouts</h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Each space is paid into its own Stripe account. A space that is not connected
          cannot be paid, and its events will not release funds.
        </p>
      </div>

      {unconnected.length > 0 && (
        <div
          className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm text-amber-800 dark:text-amber-200"
          data-testid="alert-venue-payouts-incomplete"
        >
          {unconnected.length} of your {statuses.length} space{statuses.length === 1 ? "" : "s"} cannot
          receive money yet. Connect {unconnected.length === 1 ? "it" : "them"} before hosting a paid event.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {statuses.map((venue) => (
          <VenuePayoutCard key={venue.venueId} venue={venue} />
        ))}
      </div>
    </div>
  );
}

function VenueDashboardContent() {
  const [, setLocation] = useLocation();
  const { user, isAuthenticated, hasRequiredRole, isLoading: authLoading } = useVenueAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // The section comes from the address (?tab=…), so the menu on the left
  // (VenueShell) opens it and stays visible, the same as the organiser's
  // (Tim, 29 Nov). Stripe sends the venue back to ?tab=money; older links
  // (?tab=payouts, ?tab=bookings, ?tab=partners) are mapped in resolveVenueTab.
  const search = useSearch();
  const activeTab = resolveVenueTab(search);
  const setActiveTab = (tab: string) =>
    setLocation(tab === "overview" ? VENUE_DASHBOARD_PATH : `${VENUE_DASHBOARD_PATH}?tab=${tab}`);

  // Deals groups the counterparty lifecycle: offers, agreed deals, open
  // events, flash deals and postings. The rest is the venue's own business.
  const PARTNER_TABS = VENUE_DEALS_FILTERS;
  const PARTNER_SUBTABS = [
    { value: "my-postings", label: "My Open Postings" },
    { value: "offers", label: "Offers" },
    { value: "active-deals", label: "Active Deals" },
    { value: "open-events", label: "Open Events" },
    { value: "flash-deals", label: "Flash Deals" },
  ];

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const success = params.get("stripe_success") === "true";
    const refresh = params.get("stripe_refresh") === "true";
    if (!success && !refresh) return;

    queryClient.invalidateQueries({ queryKey: ["/api/venue/stripe/connect-status"] });
    if (success) {
      toast({ title: "Stripe updated", description: "We've refreshed this venue's payout status." });
    }

    // Back on Money, without the Stripe flags in the address.
    params.delete("stripe_success");
    params.delete("stripe_refresh");
    params.set("tab", "money");
    setLocation(`${VENUE_DASHBOARD_PATH}?${params.toString()}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session_id');
    if (params.get('sponsorship') !== 'success' || !sessionId) return;

    let cancelled = false;
    apiRequest('POST', '/api/venue/sponsorship/confirm', { sessionId })
      .then(() => {
        if (cancelled) return;
        queryClient.invalidateQueries({ queryKey: ['/api/venue/pending-offers'] });
        queryClient.invalidateQueries({ queryKey: ['/api/venue/open-events'] });
        queryClient.invalidateQueries({ queryKey: ['/api/venue/analytics'] });
        toast({ title: 'Sponsorship Paid', description: 'The deal is confirmed and the event is now live.' });
        // Straight to the agreed deal, under Deals.
        setLocation(`${VENUE_DASHBOARD_PATH}?tab=active-deals`, { replace: true });
      })
      .catch((error: any) => {
        if (cancelled) return;
        toast({
          title: 'Payment Confirmation Pending',
          description: error?.message || 'Refresh in a moment to confirm the sponsorship payment.',
          variant: 'destructive',
        });
      });

    return () => { cancelled = true; };
  }, [isAuthenticated, queryClient, toast]);

  // Venue listings query - uses correct endpoint for user's own venues
  const { data: venues = [], isLoading: venuesLoading } = useQuery({
    queryKey: ["/api/user/venues"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any[], isLoading: boolean };

  // Venue bookings query
  const { data: bookings = [], isLoading: bookingsLoading } = useQuery({
    queryKey: ["/api/venue/bookings"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any[], isLoading: boolean };

  // Venue analytics query
  const { data: analytics = {}, isLoading: analyticsLoading } = useQuery({
    queryKey: ["/api/venue/analytics"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any, isLoading: boolean };

  // Task 4 — Pending Offers (Handshake inbox)
  const { data: pendingOffers = [], isLoading: offersLoading } = useQuery({
    queryKey: ["/api/venue/pending-offers"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any[], isLoading: boolean };

  const { data: activeVenueDeals = [], isLoading: activeDealsLoading } = useQuery({
    queryKey: ["/api/venue/active-deals"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any[], isLoading: boolean };

  // City filter for the Open Events feed
  const [openEventsCityFilter, setOpenEventsCityFilter] = useState("");

  // Task 4 — Venue Ledger (real sales + my share)
  const { data: ledger = { earned: 0, owed: 0, attendees: 0, eventsCount: 0, currency: "eur", events: [] }, isLoading: ledgerLoading } = useQuery({
    queryKey: ["/api/venue/ledger"],
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any, isLoading: boolean };

  // Open Events feed — experiences actively seeking a venue, optionally filtered by city
  const { data: openEvents = [], isLoading: openEventsLoading } = useQuery({
    queryKey: ["/api/venue/open-events", openEventsCityFilter],
    queryFn: async () => {
      const url = openEventsCityFilter.trim()
        ? `/api/venue/open-events?city=${encodeURIComponent(openEventsCityFilter.trim())}`
        : "/api/venue/open-events";
      const res = await apiRequest("GET", url);
      return res.json();
    },
    enabled: isAuthenticated,
    retry: false,
  }) as { data: any[], isLoading: boolean };

  // "Offer to Host" modal state
  const [offerModal, setOfferModal] = useState<{ open: boolean; event: any | null }>({ open: false, event: null });
  const [offerForm, setOfferForm] = useState<VenueOfferForm>(emptyVenueOfferForm);
  const [counterModal, setCounterModal] = useState<{ open: boolean; offer: any | null }>({ open: false, offer: null });
  const [counterForm, setCounterForm] = useState<VenueOfferForm>(emptyVenueOfferForm);

  const submitOffer = useMutation({
    mutationFn: async ({ experienceId, venueId, model, terms, message }: any) =>
      apiRequest("POST", `/api/venue/open-events/${experienceId}/offer`, { venueId, model, terms, message }),
    onSuccess: () => {
      setOfferModal({ open: false, event: null });
      setOfferForm(emptyVenueOfferForm());
      toast({ title: "Offer Submitted", description: "Your offer is awaiting admin approval. Once approved, the creator will be able to see and respond to it." });
    },
    onError: (error: any) => toast({ title: "Error", description: readableError(error, "Failed to submit offer"), variant: "destructive" }),
  });

  // The count of offers waiting for your answer sits next to Deals in the menu
  // (VenueShell, countVenueOffersWaiting; Tim, 27 Nov, point 6).

  const handleSubmitOffer = () => {
    if (!offerModal.event || !offerForm.venueId || !offerForm.model) return;
    // The vocabulary owns which key each model's number lives under, so a bid
    // cannot be sent with its amount dropped — the hand-written list here used
    // to leave Per Room / Per Night with no terms at all.
    submitOffer.mutate({
      experienceId: offerModal.event.id,
      venueId: offerForm.venueId,
      model: offerForm.model,
      terms: venueOfferTerms(offerForm),
      message: offerForm.message,
    });
  };

  const counterOffer = useMutation({
    mutationFn: async ({ experienceId, model, terms, message }: any) => {
      const response = await apiRequest("POST", `/api/venue/offers/${experienceId}/counter`, { model, terms, message });
      return response.json();
    },
    onSuccess: () => {
      setCounterModal({ open: false, offer: null });
      setCounterForm(emptyVenueOfferForm());
      queryClient.invalidateQueries({ queryKey: ["/api/venue/pending-offers"] });
      toast({ title: "Counter Offer Sent", description: "The creator can now accept or decline your proposed terms." });
    },
    onError: (error: any) => toast({ title: "Counter Offer Failed", description: error?.message || "Failed to submit counter offer", variant: "destructive" }),
  });

  const handleSubmitCounter = () => {
    if (!counterModal.offer) return;
    counterOffer.mutate({
      experienceId: counterModal.offer.id,
      model: counterForm.model,
      terms: venueOfferTerms(counterForm),
      message: counterForm.message,
    });
  };

  // Accept / Reject offer mutations
  const acceptOffer = useMutation({
    mutationFn: async (experienceId: string) => {
      const res = await apiRequest("POST", `/api/venue/offers/${experienceId}/accept`, {});
      return res.json();
    },
    onSuccess: (data: any) => {
      if (data.requiresPayment && data.checkoutUrl) {
        // Venue-Sponsored deal: redirect to Stripe Checkout to pay the sponsorship fee
        toast({ title: "Sponsorship Payment Required", description: data.message || "Complete payment to activate the event." });
        window.location.href = data.checkoutUrl;
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["/api/venue/pending-offers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/venue/active-deals"] });
      toast({ title: "Offer Accepted", description: "The experience is now Live!" });
    },
    onError: (error: any) => toast({ title: "Error", description: readableError(error, "Failed to accept offer"), variant: "destructive" }),
  });

  const rejectOffer = useMutation({
    mutationFn: (experienceId: string) => apiRequest("POST", `/api/venue/offers/${experienceId}/reject`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/venue/pending-offers"] });
      toast({ title: "Offer Rejected", description: "The creator has been notified." });
    },
    onError: (error: any) => toast({ title: "Error", description: readableError(error, "Failed to reject offer"), variant: "destructive" }),
  });

  const submitForReview = useMutation({
    mutationFn: async (venueId: string) => {
      return await apiRequest("PATCH", `/api/venues/${venueId}/submit`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/user/venues"] });
      toast({
        title: "Submitted for Review",
        description: "Your venue has been submitted and is now pending admin approval.",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/api/login"; // External auth redirect - keep window.location
        }, 500);
        return;
      }
      toast({
        title: "Submit Failed",
        description: "Failed to submit venue for review. Please try again.",
        variant: "destructive",
      });
    },
  });

  const resubmitVenue = useMutation({
    mutationFn: async (venueId: string) => {
      return await apiRequest("PATCH", `/api/venues/${venueId}/resubmit`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/user/venues"] });
      toast({ title: "Submitted for review", description: "Your venue has been sent back to the admin for review." });
    },
    onError: (error: any) => {
      toast({ title: "Resubmit failed", description: error?.message || "Something went wrong.", variant: "destructive" });
    },
  });

  const deleteVenue = useMutation({
    mutationFn: async (venueId: string) => {
      return await apiRequest("DELETE", `/api/venues/${venueId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/user/venues"] });
      toast({
        title: "Venue Deleted",
        description: "Venue listing has been successfully deleted.",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/api/login"; // External auth redirect - keep window.location
        }, 500);
        return;
      }
      toast({
        title: "Delete Failed",
        description: "Failed to delete venue. Please try again.",
        variant: "destructive",
      });
    },
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "approved":
        return <Badge className="bg-green-100 text-green-800" data-testid="badge-approved"><CheckCircle className="w-3 h-3 mr-1" />Approved</Badge>;
      case "pending":
        return <Badge className="bg-yellow-100 text-yellow-800" data-testid="badge-pending"><Clock className="w-3 h-3 mr-1" />Pending</Badge>;
      case "rejected":
        return <Badge className="bg-red-100 text-red-800" data-testid="badge-rejected"><XCircle className="w-3 h-3 mr-1" />Rejected</Badge>;
      case "draft":
        return <Badge className="bg-gray-100 text-gray-800" data-testid="badge-draft"><Edit className="w-3 h-3 mr-1" />Draft</Badge>;
      default:
        return <Badge variant="secondary">{status}</Badge>;
    }
  };

  if ((venuesLoading || bookingsLoading || analyticsLoading) || !isAuthenticated || authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full" />
      </div>
    );
  }

  if (!authLoading && !hasRequiredRole) {
    setLocation('/');
    return null;
  }

  // One title per menu item, in the menu's own words (Tim, 29 Nov).
  const SECTION_TITLE: Record<string, string> = {
    overview: "Overview",
    venues: "My venues",
    sales: "Sales",
    money: "Money",
    promote: "Promote",
    availability: "Availability",
    analytics: "Analytics",
  };
  const sectionTitle = SECTION_TITLE[activeTab] ?? (PARTNER_TABS.includes(activeTab) ? "Deals" : "Overview");
  const approvedVenueList = (venues as any[]).filter((venue) => venue.status === "approved");

  return (
    <VenueShell>
      <h1 className="mb-5 text-2xl font-bold text-gray-900 dark:text-white" data-testid="venue-section-title">{sectionTitle}</h1>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        {/* ── Overview: your listings and the main numbers ── */}
        <TabsContent value="overview" className="space-y-6">
        {/* Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <Card>
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Approved</p>
                  <p className="text-2xl font-bold text-green-600">{venues.filter((v: any) => v.status === 'approved').length}</p>
                </div>
                <CheckCircle className="w-8 h-8 text-green-500" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Pending Review</p>
                  <p className="text-2xl font-bold text-yellow-600">{venues.filter((v: any) => v.status === 'pending').length}</p>
                </div>
                <Clock className="w-8 h-8 text-yellow-500" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Drafts</p>
                  <p className="text-2xl font-bold text-gray-600">{venues.filter((v: any) => v.status === 'draft').length}</p>
                </div>
                <Edit className="w-8 h-8 text-gray-500" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Rejected</p>
                  <p className="text-2xl font-bold text-red-600">{venues.filter((v: any) => v.status === 'rejected').length}</p>
                </div>
                <XCircle className="w-8 h-8 text-red-500" />
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Task 4 — Ledger Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* What this venue has earned — never the creator's ticket takings,
              which are not the venue's money and were shown here by mistake. */}
          <Card>
            <CardContent className="p-5">
              {/* "Expected" until the payout has gone out (66.6, 66.19g): the
                  amount includes events that have not happened yet. */}
              <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Your share (expected)</p>
              <p className="text-2xl font-bold text-green-600" data-testid="venue-ledger-earned">
                {formatVenueMoney(ledger.earned, ledger.currency)}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                {ledger.mixedCurrencies
                  ? "Across agreed deals — see the breakdown for each currency"
                  : "Rev share, ticket deduction, per-head, rental, sponsorship and commitment-fee deals"}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <p className="text-sm font-medium text-gray-600 dark:text-gray-400">
                {ledger.owed > 0 ? "You owe" : "Guests hosted"}
              </p>
              <p className={`text-2xl font-bold ${ledger.owed > 0 ? "text-amber-600" : "text-gray-900 dark:text-white"}`} data-testid="venue-ledger-owed">
                {ledger.owed > 0
                  ? formatVenueMoney(ledger.owed, ledger.currency)
                  : (ledger.attendees ?? 0)}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                {ledger.owed > 0
                  ? "Sponsorship you've agreed to pay creators"
                  : "People who booked events at your venue"}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Open offers</p>
              <p className="text-2xl font-bold text-amber-600">{pendingOffers.length}</p>
              <p className="text-xs text-gray-500 mt-1">Offers still being agreed, under Deals</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Active deals</p>
              <p className="text-2xl font-bold text-green-600">{activeVenueDeals.length}</p>
              <p className="text-xs text-gray-500 mt-1">Agreed deals, under Deals</p>
            </CardContent>
          </Card>
        </div>

        </TabsContent>

        {/* ── Money: what you earn, deal by deal, and where it is paid ── */}
        <TabsContent value="money" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Your money</CardTitle>
              <CardDescription>Your own share: ticket share, add-ons and per-ticket fees, on paid sales only</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <p className="text-sm text-gray-500">This month</p>
                  <p className="text-xl font-semibold" data-testid="venue-money-month">{euro(analytics.monthlyRevenue)}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-500">Last month</p>
                  <p className="text-xl font-semibold">{euro(analytics.lastMonthRevenue)}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-500">Total</p>
                  <p className="text-xl font-semibold" data-testid="venue-money-total">{euro(analytics.totalRevenue)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

        {/* Where each figure came from. A venue asked to sponsor an event
            should be able to see the deal behind the number. */}
        {(ledger.events?.length ?? 0) > 0 && (
          <Card>
            <CardContent className="p-0">
              <div className="border-b px-5 py-4">
                <p className="font-semibold">Your deals</p>
                <p className="text-xs text-gray-500">Agreed agreements at your venues, newest first.</p>
              </div>
              <div className="divide-y">
                {ledger.events.map((event: any) => (
                  <div key={event.experienceId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3" data-testid={`venue-ledger-row-${event.experienceId}`}>
                    <div className="min-w-0">
                      <p className="truncate font-medium">{event.title}</p>
                      <p className="text-xs text-gray-500">
                        {event.dealSummary}
                        {event.startDate ? ` · ${new Date(event.startDate).toLocaleDateString()}` : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      {event.offPlatform ? (
                        <p className="text-sm text-gray-500">Settled at your counter</p>
                      ) : event.owed > 0 ? (
                        <>
                          <p className="font-semibold text-amber-600">
                            −{formatVenueMoney(event.owed, event.currency)}
                          </p>
                          <p className="text-xs text-gray-500">
                            {event.settled ? "Sponsorship paid" : "Sponsorship due"}
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="font-semibold text-green-600">
                            {formatVenueMoney(event.earned, event.currency)}
                          </p>
                          <p className="text-xs text-gray-500">{event.attendees} guest{event.attendees === 1 ? "" : "s"}</p>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

          <VenuePayoutsTab />
        </TabsContent>

          {/* Deals: the filters, a second row shown only inside Deals. */}
          {PARTNER_TABS.includes(activeTab) && (
            <div className="mb-6 flex flex-wrap gap-2 rounded-lg bg-muted/60 p-1" data-testid="partners-subtabs">
              {PARTNER_SUBTABS.map((sub) => (
                <Button
                  key={sub.value}
                  type="button"
                  variant={activeTab === sub.value ? "default" : "ghost"}
                  size="sm"
                  onClick={() => setActiveTab(sub.value)}
                  data-testid={`partners-subtab-${sub.value}`}
                >
                  {sub.label}
                  {sub.value === "my-postings" && (
                    <span className="ml-1.5 rounded bg-blue-100 px-1 text-[10px] font-medium uppercase text-blue-700">
                      new
                    </span>
                  )}
                </Button>
              ))}
            </div>
          )}

          {/* My Open Postings — the same record Collab Opportunities shows,
              filtered to what this venue posted and still has open. */}
          <TabsContent value="my-postings" className="space-y-4">
            <PartnerToolingGate inline>
            <h2 className="text-xl font-semibold">My Open Postings</h2>
            <MyOpenPostings />
          </PartnerToolingGate>
          </TabsContent>

          {/* ── Open Events Feed Tab ── */}
          {/* Creators who published with venueType="open" appear here so venue owners can reach out */}
          <TabsContent value="open-events" className="space-y-4">
            <PartnerToolingGate inline>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <h2 className="text-xl font-semibold">Open & Confirmed Events</h2>
              {/* City filter: narrows results by the event's location field */}
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                <Input
                  className="pl-9"
                  placeholder="Filter by city…"
                  value={openEventsCityFilter}
                  onChange={(e) => setOpenEventsCityFilter(e.target.value)}
                />
              </div>
            </div>

            <p className="text-sm text-gray-500">
              Discover events seeking a venue and track events already confirmed with your venue.
            </p>

            {openEventsLoading ? (
              <div className="text-center py-8 text-gray-500">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto mb-3" />
                Loading open events…
              </div>
            ) : openEvents.length === 0 ? (
              <div className="text-center py-12 text-gray-500">
                <AlertCircle className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="font-medium">No open events found</p>
                <p className="text-sm mt-1">
                  {openEventsCityFilter.trim()
                    ? `No creators are looking for a venue in "${openEventsCityFilter}" right now. Try clearing the filter.`
                    : "No creators are currently seeking a venue. Check back soon."}
                </p>
                {openEventsCityFilter.trim() && (
                  <button
                    className="mt-3 text-sm text-blue-600 underline"
                    onClick={() => setOpenEventsCityFilter("")}
                  >
                    Clear filter
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {(() => {
                  // Label maps defined inside render so they're co-located with the card UI
                  const spaceTypeLabels: Record<string, string> = {
                    coffee_shop: "Coffee Shop",
                    restaurant: "Restaurant / Bar",
                    fitness_studio: "Fitness Studio",
                    yoga_studio: "Yoga Studio",
                    coworking: "Co-working Space",
                    retail_gallery: "Retail / Gallery",
                    outdoor_park: "Outdoor / Park",
                    private_villa: "Private Villa",
                    retreat_center: "Retreat Center",
                    hotel_conference: "Hotel / Conference Room",
                    other: "Other",
                  };
                  return openEvents.map((event: any) => (
                    <Card key={event.id} className="border-blue-200 dark:border-blue-800">
                      <CardContent className="p-5">
                        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                          <div className="flex-1 space-y-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-semibold text-lg">{event.title}</h3>
                              {event.venueRelationshipStatus === 'confirmed' ? (
                                <Badge className="bg-green-100 text-green-800 border-green-300">
                                  <CheckCircle className="w-3 h-3 mr-1" />Paid / Confirmed
                                </Badge>
                              ) : (
                                <Badge className="bg-blue-100 text-blue-800 border-blue-300">
                                  <AlertCircle className="w-3 h-3 mr-1" />Seeking Venue
                                </Badge>
                              )}
                              {event.venueOpenSpaceType && (
                                <Badge variant="outline" className="text-gray-600">
                                  {spaceTypeLabels[event.venueOpenSpaceType] ?? event.venueOpenSpaceType}
                                </Badge>
                              )}
                            </div>

                            {event.shortDescription && (
                              <p className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2">
                                {event.shortDescription}
                              </p>
                            )}

                            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                              <div>
                                <p className="text-xs text-gray-500">Location</p>
                                <p className="font-medium flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-gray-400" />
                                  {event.location || "—"}
                                </p>
                              </div>
                              <div>
                                <p className="text-xs text-gray-500">Start Date</p>
                                <p className="font-medium">
                                  {event.startDate ? new Date(event.startDate).toLocaleDateString() : "—"}
                                </p>
                              </div>
                              <div>
                                <p className="text-xs text-gray-500">End Date</p>
                                <p className="font-medium">
                                  {event.endDate ? new Date(event.endDate).toLocaleDateString() : "—"}
                                </p>
                              </div>
                              <div>
                                <p className="text-xs text-gray-500">Event Size</p>
                                <p className="font-medium flex items-center gap-1">
                                  <Users className="w-3 h-3 text-gray-400" />
                                  {event.maxParticipants ? `${event.maxParticipants} people` : "—"}
                                </p>
                              </div>
                            </div>

                            <DigitalHandshakeContract
                              contract={event.requestedContract}
                              price={event.price}
                              maxParticipants={event.maxParticipants}
                              currency={event.currency}
                              addons={event.dealAddons}
                              nights={nightsBetween(event.startDate, event.endDate)}
                              eventUrl={`/experience/${event.slug || event.id}`}
                            />

                            {isVenueDealSelectable(event.venueTargetDeal) && (
                              <div className="flex items-center gap-2 text-sm">
                                <span className="text-gray-500">Preferred deal:</span>
                                <Badge className="bg-green-100 text-green-800 border-green-300">
                                  {getVenueDealLabel(event.venueTargetDeal, venueCurrencySymbol(event.currency))}
                                </Badge>
                              </div>
                            )}
                          </div>

                          {/* Offer to Host — opens modal for venue owner to submit Commercial Model */}
                          {event.venueRelationshipStatus !== 'confirmed' && (() => {
                            const approvedVenues = venues.filter((v: any) => v.status === 'approved');
                            const hasApproved = approvedVenues.length > 0;
                            return (
                              <div className="shrink-0">
                                <Button
                                  className="bg-blue-600 hover:bg-blue-700 text-white w-full md:w-auto disabled:opacity-60"
                                  onClick={() => {
                                    setOfferForm(venueOfferFormFromContract(event.requestedContract, approvedVenues[0]?.id ?? ""));
                                    setOfferModal({ open: true, event });
                                  }}
                                  disabled={!hasApproved}
                                  title={
                                    hasApproved
                                      ? undefined
                                      : venues.length === 0
                                        ? "List a venue before you can offer to host"
                                        : "Your venue must be approved by admin before you can submit offers"
                                  }
                                  data-testid={`button-offer-to-host-${event.id}`}
                                >
                                  <Send className="w-4 h-4 mr-2" />
                                  Offer to Host
                                </Button>
                                {/* A disabled button fires nothing, so without a
                                    reason beside it the click simply appeared to
                                    do nothing. The no-venue case had no message
                                    at all — only the pending-approval one did. */}
                                {!hasApproved && (
                                  venues.length > 0 ? (
                                    <p className="text-xs text-amber-600 mt-1" data-testid="text-venue-pending">
                                      Venue pending admin approval
                                    </p>
                                  ) : (
                                    <p className="text-xs text-amber-600 mt-1" data-testid="text-no-venue-listed">
                                      <Link href="/venue-profile-setup" className="underline">
                                        List your venue
                                      </Link>{" "}
                                      to offer to host events.
                                    </p>
                                  )
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </CardContent>
                    </Card>
                  ));
                })()}
              </div>
            )}
          </PartnerToolingGate>
          </TabsContent>

          {/* ── Pending Offers Tab ── */}
          <TabsContent value="offers" className="space-y-4">
            <PartnerToolingGate inline>
            <h2 className="text-xl font-semibold">Pending Offers</h2>
            {offersLoading ? (
              <div className="text-center py-8 text-gray-500">Loading offers…</div>
            ) : pendingOffers.length === 0 ? (
              <div className="text-center py-12 text-gray-500">
                <DollarSign className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="font-medium">No pending offers</p>
                <p className="text-sm mt-1">When a creator proposes an event at your venue, it will appear here.</p>
              </div>
            ) : (
              pendingOffers.map((offer: any) => {
                const contract = offer.contract || {};
                const counterAwaitingCreator = isCounterAwaitingCreator(contract.status);
                return (
                  <Card
                    key={offer.id}
                    className={counterAwaitingCreator
                      ? "border-blue-200 dark:border-blue-800"
                      : "border-amber-200 dark:border-amber-800"}
                  >
                    <CardContent className="p-5">
                      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                        <div className="flex-1 space-y-2">
                          <div className="flex items-center gap-2">
                            <h3 className="font-semibold text-lg">{offer.title}</h3>
                            <Badge
                              className={counterAwaitingCreator
                                ? "bg-blue-100 text-blue-800 border-blue-300"
                                : "bg-amber-100 text-amber-800 border-amber-300"}
                              data-testid={`venue-offer-status-${offer.id}`}
                            >
                              {counterAwaitingCreator ? (
                                <><Send className="w-3 h-3 mr-1" />{COUNTER_SENT_STATUS_LABEL}</>
                              ) : (
                                <><Clock className="w-3 h-3 mr-1" />Incoming Offer</>
                              )}
                            </Badge>
                          </div>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                            <div>
                              <p className="text-xs text-gray-500">Start Date</p>
                              <p className="font-medium">{offer.startDate ? new Date(offer.startDate).toLocaleDateString() : '—'}</p>
                            </div>
                            <div>
                              <p className="text-xs text-gray-500">End Date</p>
                              <p className="font-medium">{offer.endDate ? new Date(offer.endDate).toLocaleDateString() : '—'}</p>
                            </div>
                            <div>
                              <p className="text-xs text-gray-500">Max Capacity</p>
                              <p className="font-medium">{offer.maxParticipants ?? '—'} people</p>
                            </div>
                            <div>
                              <p className="text-xs text-gray-500">Ticket Price</p>
                              <p className="font-medium">{Number(offer.price) > 0 ? `${euro(offer.price)} per person` : 'Free'}</p>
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
                            Your counter offer is visible to the creator. No further action is needed while they review it.
                          </div>
                        ) : (
                          <div className="flex md:flex-col gap-2 shrink-0">
                            <Button
                              className="bg-green-600 hover:bg-green-700 text-white flex-1 md:flex-none"
                              onClick={() => acceptOffer.mutate(offer.id)}
                              disabled={acceptOffer.isPending}
                            >
                              <CheckCircle className="w-4 h-4 mr-1" />
                              Accept
                            </Button>
                            <Button
                              variant="outline"
                              className="border-blue-300 text-blue-700 hover:bg-blue-50 flex-1 md:flex-none"
                              onClick={() => {
                                setCounterForm(venueOfferFormFromContract(contract, offer.linkedVenueId || offer.venue?.id || ""));
                                setCounterModal({ open: true, offer });
                              }}
                              disabled={counterOffer.isPending}
                            >
                              <RefreshCw className="w-4 h-4 mr-1" />
                              Counter Offer
                            </Button>
                            <Button
                              variant="outline"
                              className="border-red-300 text-red-600 hover:bg-red-50 flex-1 md:flex-none"
                              onClick={() => rejectOffer.mutate(offer.id)}
                              disabled={rejectOffer.isPending}
                            >
                              <XCircle className="w-4 h-4 mr-1" />
                              Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </PartnerToolingGate>
          </TabsContent>

          <TabsContent value="active-deals" className="space-y-4">
            <PartnerToolingGate inline>
            <div>
              <h2 className="text-xl font-semibold">Active Deals</h2>
              <p className="mt-1 text-sm text-gray-500">Accepted venue agreements remain here for ongoing reference.</p>
            </div>
            {activeDealsLoading ? (
              <div className="text-center py-8 text-gray-500">Loading active deals...</div>
            ) : activeVenueDeals.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-gray-500">
                  <Handshake className="mx-auto mb-3 h-12 w-12 opacity-30" />
                  <p className="font-medium">No active deals yet</p>
                  <p className="mt-1 text-sm">Accepted creator agreements will move here automatically.</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {activeVenueDeals.map((deal: any) => {
                  const experience = deal.experience || {};
                  const venue = deal.venue || {};
                  return (
                    <Card key={`${deal.source}-${deal.id}`} className="border-green-200 bg-green-50/30 dark:border-green-800 dark:bg-green-950/20">
                      <CardContent className="p-5">
                        <div className="mb-4 flex items-start justify-between gap-3">
                          <div>
                            <h3 className="font-semibold text-lg">{experience.title || "Experience"}</h3>
                            <p className="mt-1 text-sm text-gray-500">{venue.name || "Venue"}</p>
                          </div>
                          <Badge className="bg-green-100 text-green-800 border-green-300">
                            <CheckCircle className="w-3 h-3 mr-1" />Active Deal
                          </Badge>
                        </div>
                        <DigitalHandshakeContract
                          contract={deal}
                          price={experience.price}
                          maxParticipants={experience.maxParticipants}
                          currency={experience.currency}
                          nights={nightsBetween(experience.startDate, experience.endDate)}
                          eventUrl={`/experience/${experience.slug || experience.id}`}
                          addons={deal.dealAddons}
                          barterTerms={deal.barterTerms}
                          minimumGroup={deal.minimumGroup ?? null}
                          history={deal.history}
                          agreementUrl={deal.source === "contract" && experience.id ? `/deals/venue/${experience.id}` : null}
                        />
                        {deal.acceptedAt && (
                          <p className="mt-3 text-xs text-gray-500">Accepted {new Date(deal.acceptedAt).toLocaleDateString()}</p>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </PartnerToolingGate>
          </TabsContent>

          <TabsContent value="venues" className="space-y-6">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <p className="text-sm text-gray-600 dark:text-gray-400">Your listings and where each one is in the review.</p>
              <Button
                onClick={() => setLocation('/venues/new')}
                className="flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                Add New Venue
              </Button>
            </div>

            {venuesLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
              </div>
            ) : venues.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <Building className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No venues listed yet</h3>
                  <p className="text-gray-600 dark:text-gray-400 mb-4">Start by listing your first venue</p>
                  <Button onClick={() => setLocation('/venues/new')}>
                    List Your Venue
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {venues.map((venue: any) => (
                  <Card key={venue.id} className="overflow-hidden">
                    <div className="aspect-video bg-gray-200 dark:bg-gray-700">
                      {/* venue.images does not exist on the venues table — the
                          builder saves coverImageUrl and galleryImages. */}
                      {getVenueImage(venue) ? (
                        <img
                          src={getVenueImage(venue) || ''}
                          alt={venue.name}
                          className="w-full h-full object-cover"
                          data-testid={`img-venue-${venue.id}`}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Building className="w-12 h-12 text-gray-400" />
                        </div>
                      )}
                    </div>
                    <CardContent className="p-4">
                      <div className="flex justify-between items-start mb-2">
                        <h3 className="font-semibold text-lg truncate">{venue.name}</h3>
                        {getStatusBadge(venue.status)}
                      </div>
                      <div className="flex items-center gap-2 text-sm text-gray-500 mb-3">
                        <MapPin className="w-4 h-4" />
                        <span className="truncate">{venue.location}</span>
                      </div>
                      <p className="text-gray-600 dark:text-gray-400 text-sm mb-3 line-clamp-2">
                        {venue.description}
                      </p>
                      <div className="flex justify-between items-center text-sm text-gray-500 mb-4">
                        <span>{venue.venueType}</span>
                        <span>Capacity: {venue.capacity}</span>
                      </div>
                      {venue.status === 'draft' && (
                        <Button
                          className="w-full mb-2 bg-blue-600 hover:bg-blue-700"
                          size="sm"
                          onClick={() => submitForReview.mutate(venue.id)}
                          disabled={submitForReview.isPending}
                          data-testid="button-submit-review"
                        >
                          <CheckCircle className="w-3 h-3 mr-1" />
                          Submit for Review
                        </Button>
                      )}

                      {venue.status === 'rejected' && (() => {
                        const count = venue.rejectionCount ?? 0;
                        const locked = count >= 3;
                        return (
                          <div className="mb-2 rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
                            <div className="flex items-start gap-2">
                              <XCircle className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-medium text-red-700">Rejected by admin</p>
                                {venue.reviewNotes && (
                                  <p className="text-xs text-red-600 mt-0.5">{venue.reviewNotes}</p>
                                )}
                              </div>
                              <span className="text-xs text-red-400 shrink-0">{count}/3</span>
                            </div>
                            {!locked && count >= 1 && (
                              <div className="flex items-start gap-1 rounded bg-amber-50 border border-amber-200 px-2 py-1.5">
                                <AlertTriangle className="h-3 w-3 text-amber-500 mt-0.5 shrink-0" />
                                <p className="text-xs text-amber-700">
                                  {count === 2
                                    ? "Warning: if rejected again you must create a new listing."
                                    : "If this offer is rejected 3 times, you will need to create a new offer."}
                                </p>
                              </div>
                            )}
                            {locked && (
                              <div className="flex items-start gap-1 rounded bg-red-100 border border-red-300 px-2 py-1.5">
                                <AlertTriangle className="h-3 w-3 text-red-600 mt-0.5 shrink-0" />
                                <p className="text-xs text-red-700 font-medium">Rejected 3 times. Please create a new listing.</p>
                              </div>
                            )}
                            {!locked && (
                              <Button
                                className="w-full bg-blue-600 hover:bg-blue-700"
                                size="sm"
                                onClick={() => resubmitVenue.mutate(venue.id)}
                                disabled={resubmitVenue.isPending}
                                data-testid="button-resubmit-venue"
                              >
                                <RefreshCw className="w-3 h-3 mr-1" />
                                Submit Again
                              </Button>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setLocation(
                            venue.status === 'approved'
                              ? (venue.slug ? `/v/${venue.slug}` : `/v/${venue.id}`)
                              : `/venues/new?edit=${venue.id}`
                          )}
                          className="flex-1"
                          data-testid="button-view-venue"
                        >
                          <Eye className="w-3 h-3 mr-1" />
                          View
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setLocation(`/venues/new?edit=${venue.id}`)}
                          className="flex-1"
                          data-testid="button-edit-venue"
                        >
                          <Edit className="w-3 h-3 mr-1" />
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => deleteVenue.mutate(venue.id)}
                          disabled={deleteVenue.isPending}
                          data-testid="button-delete-venue"
                        >
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ── Flash Deals Tab ── */}
          {/* Dates the venue wants filled, broadcast to creators in their own words. */}
          <TabsContent value="flash-deals" className="space-y-4">
            <PartnerToolingGate inline>
            <VenueFlashDeals
              venues={(venues as any[])
                .filter((venue) => venue.status === 'approved')
                .map((venue) => ({ id: venue.id, name: venue.name }))}
            />
          </PartnerToolingGate>
          </TabsContent>

          <TabsContent value="sales" className="space-y-6">
            <p className="text-sm text-gray-600 dark:text-gray-400">Tickets and add-ons sold for the events at your venues.</p>
            {/* Per event: who to expect, check-ins and add-ons to prepare, so a
                venue no longer has to ask the organiser before the doors open. */}
            <VenueSales />
          </TabsContent>

          <TabsContent value="availability" className="space-y-6">
            <div className="space-y-6">
              {/* Open a slot on one sheet (board PF4). */}
              {venues.length > 0 && (
                <VenueOpenSlots venues={venues.map((venue: any) => ({ id: venue.id, name: venue.name, approved: venue.approved }))} />
              )}
              {venues.length === 0 ? (
                <Card>
                  <CardContent className="text-center py-12">
                    <Calendar className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                    <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No venues to manage</h3>
                    <p className="text-gray-600 dark:text-gray-400 mb-4">Create a venue first to manage its availability</p>
                    <Button onClick={() => setLocation('/venues/new')}>
                      List Your Venue
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-6">
                  {venues.map((venue: any) => (
                    <Card key={venue.id}>
                      <CardHeader>
                        <div className="flex items-center justify-between">
                          <div>
                            <CardTitle>{venue.name}</CardTitle>
                            <CardDescription>{venue.city}</CardDescription>
                          </div>
                          <Badge variant={venue.approved ? "default" : "secondary"}>
                            {venue.approved ? "Approved" : venue.status}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-6">
                        <VenueIcalSync venueId={venue.id} />
                        <VenueAvailabilityManager venueId={venue.id} />
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          </TabsContent>

          {/* ── Promote: not built for venues yet; says so, with what already works ── */}
          <TabsContent value="promote" className="space-y-6">
            <Card data-testid="venue-promote-empty">
              <CardContent className="py-10 text-center">
                <Megaphone className="mx-auto mb-4 h-12 w-12 text-gray-400" />
                <h3 className="mb-2 text-lg font-medium text-gray-900 dark:text-white">Promote tools for venues are coming</h3>
                <p className="mx-auto max-w-lg text-gray-600 dark:text-gray-400">
                  This is where you will promote your venue and the dates you want filled.
                  Until then you can share your public venue page, and post a Flash Deal under Deals so organisers see a date you want filled.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button variant="outline" onClick={() => setActiveTab("flash-deals")} data-testid="button-promote-flash-deals">
                    Post a Flash Deal
                  </Button>
                </div>
              </CardContent>
            </Card>
            {approvedVenueList.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Your public venue pages</CardTitle>
                  <CardDescription>The page organisers and guests see. Share the link anywhere.</CardDescription>
                </CardHeader>
                <CardContent className="divide-y p-0">
                  {approvedVenueList.map((venue: any) => {
                    const href = `/v/${venue.slug || venue.id}`;
                    return (
                      <div key={venue.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{venue.name}</p>
                          <p className="truncate text-xs text-gray-500">{window.location.origin}{href}</p>
                        </div>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              navigator.clipboard?.writeText(`${window.location.origin}${href}`)
                                .then(() => toast({ title: "Link copied" }))
                                .catch(() => toast({ title: "Could not copy the link", variant: "destructive" }));
                            }}
                            data-testid={`button-copy-venue-link-${venue.id}`}
                          >
                            Copy link
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setLocation(href)}>
                            <ExternalLink className="mr-1 h-3 w-3" />
                            Open
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* ── Analytics: how your venue performs (money is under Money) ── */}
          <TabsContent value="analytics" className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Sales at your venues</CardTitle>
                <CardDescription>Paid sales only. Cancelled and refunded ones are not counted.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <p className="text-sm text-gray-500">Sales</p>
                    <p className="text-xl font-semibold" data-testid="venue-analytics-sales">{analytics.totalBookings || 0}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">Places filled</p>
                    <p className="text-xl font-semibold">{analytics.occupancyRate || 0}%</p>
                    <p className="text-xs text-gray-500">Of the places offered at your events</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">Your share per sale</p>
                    <p className="text-xl font-semibold">{euro(analytics.averageBookingValue)}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
            <p className="text-sm text-gray-500">
              More is planned here, such as sales over time and which events bring the most guests. It is not built yet.
            </p>
          </TabsContent>
        </Tabs>

      {/* ── Offer to Host Modal ── */}
      <Dialog open={offerModal.open} onOpenChange={(open) => setOfferModal(m => ({ ...m, open }))}>
        {/* The event summary, the creator's terms and the deal fields make this
            taller than a laptop screen. Without a scroll the Submit button sits
            off-screen and the venue cannot answer at all. */}
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Offer to Host: {offerModal.event?.title}</DialogTitle>
            <DialogDescription>
              Submit your Commercial Model to the creator. They'll review all offers and accept one.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* The dates are the first thing a venue needs — they cannot judge a
                deal without knowing which days their space would be committed. */}
            <div className="grid grid-cols-2 gap-3 rounded-md border bg-gray-50 p-3 text-sm dark:bg-gray-900" data-testid="offer-modal-event-summary">
              <div>
                <p className="text-xs text-gray-500">Start date</p>
                <p className="font-medium flex items-center gap-1" data-testid="offer-modal-start-date">
                  <Calendar className="w-3 h-3 text-gray-400" />
                  {offerModal.event?.startDate ? formatEventDate(offerModal.event.startDate) : "—"}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500">End date</p>
                <p className="font-medium flex items-center gap-1" data-testid="offer-modal-end-date">
                  <Calendar className="w-3 h-3 text-gray-400" />
                  {offerModal.event?.endDate ? formatEventDate(offerModal.event.endDate) : "—"}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500">Nights held</p>
                <p className="font-medium" data-testid="offer-modal-duration">
                  {describeEventDuration(offerModal.event?.startDate, offerModal.event?.endDate)}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500">Event size</p>
                <p className="font-medium flex items-center gap-1">
                  <Users className="w-3 h-3 text-gray-400" />
                  {offerModal.event?.maxParticipants ? `${offerModal.event.maxParticipants} people` : "—"}
                </p>
              </div>
              {offerModal.event?.location && (
                <div className="col-span-2">
                  <p className="text-xs text-gray-500">Location</p>
                  <p className="font-medium flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-gray-400" />
                    {offerModal.event.location}
                  </p>
                </div>
              )}
            </div>

            {offerModal.event?.requestedContract && (
              <div className="rounded-md border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950/30">
                <p className="mb-2 text-xs font-semibold text-blue-800 dark:text-blue-200">Creator's requested terms</p>
                <DigitalHandshakeContract
                  contract={offerModal.event.requestedContract}
                  price={offerModal.event.price}
                  maxParticipants={offerModal.event.maxParticipants}
                  currency={offerModal.event.currency}
                  addons={offerModal.event.dealAddons}
                  nights={nightsBetween(offerModal.event.startDate, offerModal.event.endDate)}
                />
              </div>
            )}
            {/* Venue selector — only approved venues can be offered */}
            {venues.filter((v: any) => v.status === 'approved').length > 1 && (
              <div>
                <Label>Which venue are you offering?</Label>
                <Select value={offerForm.venueId} onValueChange={(v) => setOfferForm(f => ({ ...f, venueId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select venue" /></SelectTrigger>
                  <SelectContent>
                    {venues.filter((v: any) => v.status === 'approved').map((v: any) => (
                      <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Same shared vocabulary as the Event Builder, filtered to the
                deals that make sense for this event's length. */}
            <VenueDealFields
              form={offerForm}
              setForm={setOfferForm}
              currency={offerModal.event?.currency}
              allowUntracked={offerModal.event?.manualDealUnlocked === true}
              isDaytime={isSingleDayExperience({
                experienceType: offerModal.event?.experienceType,
                startDate: offerModal.event?.startDate,
                endDate: offerModal.event?.endDate,
              })}
            />

            {offerForm.model === "venue_sponsored" && (
              <p className="text-xs text-gray-500">
                You will be charged this amount via Stripe when the creator accepts. It reaches them 24 hours after the event.
              </p>
            )}
            {offerForm.model === "upfront_rental" && (
              <p className="text-xs text-gray-500">
                The creator is charged this rental fee the moment they accept. You receive it 24 hours after the event.
              </p>
            )}

            {/* Optional message */}
            <div>
              <Label>Message to Creator (optional)</Label>
              <Textarea
                placeholder="Introduce your space and why it's a great fit for this event…"
                rows={3}
                value={offerForm.message}
                onChange={e => setOfferForm(f => ({ ...f, message: e.target.value }))}
              />
            </div>

            <Button
              className="w-full bg-blue-600 hover:bg-blue-700 text-white"
              onClick={handleSubmitOffer}
              disabled={submitOffer.isPending || !offerForm.venueId || !isVenueOfferFormValid(offerForm, offerModal.event?.manualDealUnlocked === true)}
            >
              <Send className="w-4 h-4 mr-2" />
              {submitOffer.isPending ? "Submitting…" : "Submit Offer to Creator"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={counterModal.open} onOpenChange={(open) => setCounterModal((current) => ({ ...current, open }))}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Counter Offer: {counterModal.offer?.title}</DialogTitle>
            <DialogDescription>
              Adjust the creator's proposed commercial terms. The creator will review your counter before the venue is confirmed.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {counterModal.offer?.contract && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                <p className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-200">Creator's original offer</p>
                <DigitalHandshakeContract
                  contract={counterModal.offer.contract}
                  price={counterModal.offer.price}
                  maxParticipants={counterModal.offer.maxParticipants}
                  currency={counterModal.offer.currency}
                  nights={nightsBetween(counterModal.offer.startDate, counterModal.offer.endDate)}
                  addons={counterModal.offer.dealAddons}
                  barterTerms={counterModal.offer.barterTerms}
                  minimumGroup={counterModal.offer.minimumGroup ?? null}
                />
              </div>
            )}

            <VenueDealFields
              form={counterForm}
              setForm={setCounterForm}
              currency={counterModal.offer?.currency}
              allowUntracked={counterModal.offer?.manualDealUnlocked === true}
              isDaytime={isSingleDayExperience({
                experienceType: counterModal.offer?.experienceType,
                startDate: counterModal.offer?.startDate,
                endDate: counterModal.offer?.endDate,
              })}
            />

            <div>
              <Label>Message to Creator (optional)</Label>
              <Textarea
                placeholder="Explain the terms you are proposing..."
                rows={3}
                value={counterForm.message}
                onChange={(event) => setCounterForm((current) => ({ ...current, message: event.target.value }))}
              />
            </div>

            <Button
              className="w-full bg-blue-600 hover:bg-blue-700 text-white"
              onClick={handleSubmitCounter}
              disabled={counterOffer.isPending || !isVenueOfferFormValid(counterForm, counterModal.offer?.manualDealUnlocked === true)}
            >
              <Send className="w-4 h-4 mr-2" />
              {counterOffer.isPending ? "Sending..." : "Send Counter Offer"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </VenueShell>
  );
}

export default function VenueDashboard() {
  return (
    <ProtectedRoute requiredRole="venue_provider">
      <VenueDashboardContent />
    </ProtectedRoute>
  );
}
