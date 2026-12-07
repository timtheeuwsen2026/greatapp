import AddonChoicePicker from "@/components/AddonChoicePicker";
import { eventCategoryLabel } from "@shared/eventCategories";
import { getTicketAddons, type AddonSelection } from "@shared/addonChoices";
import TicketRegistrationBreakdown from "@/components/TicketRegistrationBreakdown";
import { bookingClosedMessage, hasExperiencePassed } from "@shared/eventLifecycle";
import { EVENT_PHASE_LABEL, eventPhase, eventStartsAt, formatEventWhen } from "@shared/eventTime";
import { cityOfEvent } from "@shared/cities";
import { useLocation, useRoute, useSearch } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import Navigation from "@/components/navigation";
import SimpleSmartButton from "@/components/simple-smart-button";
import ParticipantAvatars from "@/components/participant-avatars";
import { SocialProofGallery } from "@/components/SocialProofGallery";
import EventContentLibrary from "@/components/EventContentLibrary";
import ParticipantList from "@/components/ParticipantList";
import { ParticipantInteractions } from "@/components/participant-interactions";
import { EventSocialProofToast } from "@/components/EventSocialProofToast";
import MVGProgressWidget from "@/components/MVGProgressWidget";
import ShareButton from "@/components/ShareButton";
import { ShareKitModal } from "@/components/ShareKitModal";
import CreatorProfileCard from "@/components/creator-profile-card";
import { LocationMap, AddressLink } from "@/components/LocationMap";
import { WaitingForVenueBadge } from "@/components/WaitingForVenueBadge";
import { ReviewSummary } from "@/components/ReviewSummary";
import OrganiserTurnout from "@/components/OrganiserTurnout";
import { EventAttendanceProgress } from "@/components/AttendanceProgress";
import PromoterReferralCard, { type PromoterReferralProfile } from "@/components/promoter-referral-card";
import ParticipantReferralPerkCard from "@/components/participant-referral-perk-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { useRealtimeMVGUpdates } from "@/hooks/useRealtimeUpdates";
import { apiRequest, authHeaders, queryClient } from "@/lib/queryClient";
import { normalizeImageUrl } from "@/lib/utils";
import { isMvgStillForming } from "@/lib/experienceAvailability";
import { getTicketAddon } from "@shared/ticketAddons";
import { discountBannerText } from "@shared/discountLinks";
import { formatCapacityParticipantCount, formatMvgParticipantCount } from "@/lib/participantCounts";
import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import TicketQr from "@/components/TicketQr";
import { ChatTeaser } from "@/components/ChatTeaser";
import { VenueInfoCard } from "@/components/VenueInfoCard";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useMyBookings } from "@/hooks/useMyBookings";
import { participantStatus } from "@shared/participantStatus";
import { readableCode } from "@shared/readableCode";
import { 
  ExperienceWithStats, 
  ConvertReservationResponse, 
  Reservation, 
  Booking,
  ParticipantWithProfile,
  ExperienceAvailability 
} from "@shared/schema";
import { 
  MapPin, 
  Calendar, 
  Users, 
  Star, 
  Heart, 
  Share2,
  Clock,
  DollarSign,
  MessageCircle,
  Coffee,
  UserPlus,
  Timer,
  CheckCircle,
  AlertCircle,
  Shield,
  Briefcase,
  Ticket,
  Rocket,
  FileText
} from "lucide-react";

type CreatorTrustProfile = {
  id?: string;
  firstName?: string | null;
  lastName?: string | null;
  profileImageUrl?: string | null;
  displayName?: string | null;
  profilePhoto?: string | null;
  tagline?: string | null;
  bio?: string | null;
  location?: string | null;
  expertiseTags?: string[];
  socialLink?: string | null;
  brandKitSquareUrl?: string | null;
  brandKitVerticalUrl?: string | null;
};

/**
 * The one event page (Tim, 2 and 5 Dec). /e/<slug> is the address everyone
 * shares; /experiences/<id> and /experience/<id> open the same page and the
 * address bar moves to /e/<slug>. Home, Events and Plan all land here.
 *
 * Order, like Luma: photo, title, date and time, the "N more people needed"
 * block, compact booking, the map with the address, the people going, About,
 * chat and community hub, itinerary, venue details, host, reviews. A person
 * who booked sees "You're going", their ticket with the QR code and the chat,
 * never Book Now.
 */
export default function ExperienceDetails() {
  const [, singularParams] = useRoute("/experience/:id");
  const [, pluralParams] = useRoute("/experiences/:id");
  const [, shortParams] = useRoute("/e/:slugOrId");
  const [currentLocation, setLocation] = useLocation();
  const { isAuthenticated, user } = useAuth();
  const { toast } = useToast();
  // An id or a slug: the API answers both.
  const experienceId = singularParams?.id || pluralParams?.id || shortParams?.slugOrId;
  // wouter's location is the path alone, so the ?ref= a partner's link brings
  // has to come from the query string.
  const search = useSearch();
  const promoterRefCode = useMemo(() => new URLSearchParams(search).get("ref"), [search]);

  // Connect to WebSocket for real-time MVG updates
  const { isConnected } = useRealtimeMVGUpdates(experienceId || '');

  // Ticket selection state - auto-select first ticket when available
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [ticketQuantities, setTicketQuantities] = useState<Record<string, number>>({});
  // Combi-Ticket add-ons the buyer has opted into, per ticket. Nothing is
  // pre-selected: the add-on is an offer, and a buyer who ignores it books the
  // plain RSVP they came for.
  const [addonSelections, setAddonSelections] = useState<Record<string, AddonSelection[]>>({});
  const [addonQuantities, setAddonQuantities] = useState<Record<string, number>>({});
  const [showShareModal, setShowShareModal] = useState(false);

  // A pending experience is only visible to its creator, an admin, or a link
  // carrying its preview token. The token arrives in the page URL and has to be
  // forwarded to the API, or the creator's own Preview link 404s.
  const previewToken = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("preview")
    : null;

  const { data: experience, isLoading, error } = useQuery<ExperienceWithStats>({
    queryKey: ["/api/experiences", experienceId, previewToken ?? ""],
    enabled: !!experienceId,
    refetchInterval: 30_000,
    queryFn: async () => {
      const url = `/api/experiences/${experienceId}`
        + (previewToken ? `?preview=${encodeURIComponent(previewToken)}` : "");
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const failure: any = new Error(body?.message || "Failed to load experience details.");
        failure.reason = body?.reason;
        throw failure;
      }
      return res.json();
    },
  });

  // Helper function to get stable ticket ID (ticketSkus in JSON may not have id field, use sourceRoomId)
  const getTicketId = (ticket: any, index: number) => ticket.id || ticket.sourceRoomId || `ticket-${index}`;
  
  // Auto-select first available ticket or room when experience loads
  useEffect(() => {
    if (selectedTicketId) return; // Already selected
    
    // Try ticketSkus first
    if (experience?.ticketSkus && experience.ticketSkus.length > 0) {
      const firstAvailableIndex = experience.ticketSkus.findIndex((t: any) => {
        const spotsLeft = (t.ticketCapacity || 0) - (t.soldCount || 0);
        return spotsLeft > 0;
      });
      if (firstAvailableIndex >= 0) {
        const firstAvailable = experience.ticketSkus[firstAvailableIndex];
        setSelectedTicketId(getTicketId(firstAvailable, firstAvailableIndex));
        return;
      }
    }
    
    // Try rooms if no ticketSkus
    if (experience?.rooms && Array.isArray(experience.rooms) && experience.rooms.length > 0) {
      const ticketSkus = experience.ticketSkus || [];
      const firstAvailableRoom = experience.rooms.find((room: any) => {
        const matchingSku = ticketSkus.find((sku: any) => sku.sourceRoomId === room.id);
        const roomSoldCount = matchingSku?.soldCount || room.soldCount || 0;
        const roomAvailable = ((room.quantity || 1) * (room.capacity || 1)) - roomSoldCount;
        return roomAvailable > 0;
      });
      if (firstAvailableRoom) {
        const matchingSku = ticketSkus.find((sku: any) => sku.sourceRoomId === firstAvailableRoom.id);
        // Use sourceRoomId for consistency
        setSelectedTicketId(matchingSku?.sourceRoomId || matchingSku?.id || firstAvailableRoom.id);
      }
    }
  }, [experience?.ticketSkus, experience?.rooms, selectedTicketId]);
  
  // Get selected ticket details for CTA (handles both ticketSkus and rooms)
  const selectedTicket = useMemo(() => {
    if (!selectedTicketId) return null;
    
    // Match by ticketId (id || sourceRoomId) - consistent with getTicketId helper
    if (experience?.ticketSkus) {
      const matchIndex = experience.ticketSkus.findIndex((t: any, i: number) => 
        getTicketId(t, i) === selectedTicketId
      );
      if (matchIndex >= 0) return experience.ticketSkus[matchIndex];
    }
    
    // Then try to find via room (for backwards compatibility)
    if (experience?.rooms && Array.isArray(experience.rooms)) {
      const ticketSkus = experience.ticketSkus || [];
      for (const room of experience.rooms) {
        const matchingSku = ticketSkus.find((sku: any) => sku.sourceRoomId === room.id);
        // Match by sourceRoomId
        if (matchingSku?.sourceRoomId === selectedTicketId || matchingSku?.id === selectedTicketId) {
          return matchingSku;
        }
        // If room.id matches and there's no sku, create a pseudo-ticket from room data
        if (room.id === selectedTicketId) {
          const roomAny = room as any;
          return {
            id: room.id,
            sourceRoomId: room.id,
            pricePerPerson: roomAny.pricePerPerson || 0,
            depositPerPerson: roomAny.depositPerPerson || 0,
            ticketName: room.name || roomAny.roomName
          };
        }
      }
    }
    
    return null;
  }, [experience?.ticketSkus, experience?.rooms, selectedTicketId]);

  // Check if current user is the experience creator
  const isCreator = experience?.creatorId === user?.id;

  // Check if user is authorized to see participant lists (privacy OR creator)
  const canViewParticipants = experience?.showParticipantList || isCreator;

  // Fetch participants using the standard participants endpoint
  const { data: participants, isLoading: participantsLoading } = useQuery({
    queryKey: ["/api/experiences", experienceId, "participants"],
    enabled: !!experienceId && canViewParticipants,
  });

  // Fetch available participant roles for this experience
  const { data: participantRoles } = useQuery({
    queryKey: ["/api/experiences", experienceId, "participant-roles"],
    enabled: !!experienceId,
  });

  // Fetch role assignments for this experience
  const { data: roleAssignments } = useQuery({
    queryKey: ["/api/experiences", experienceId, "role-assignments"],
    enabled: !!experienceId && isAuthenticated,
  });

  const applyForRole = useMutation({
    mutationFn: async (roleId: string) => {
      const response = await apiRequest("POST", `/api/experiences/${experienceId}/role-assignments`, { roleId });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/experiences", experienceId, "role-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/community/role-opportunities"] });
      queryClient.invalidateQueries({ queryKey: ["/api/participant/role-applications"] });
      toast({
        title: "Application sent",
        description: "A confirmation email is on its way. Track the application under My Gigs in your dashboard.",
      });
    },
    onError: (error: any) => toast({
      title: "Application not sent",
      description: error?.message || "Please try again.",
      variant: "destructive",
    }),
  });

  // Fetch creator profile
  const { data: creatorProfile } = useQuery<CreatorTrustProfile>({
    queryKey: ["/api/users", experience?.creatorId],
    enabled: !!experience?.creatorId,
  });

  const { data: promoterProfile } = useQuery<PromoterReferralProfile>({
    queryKey: ["/api/promoter-profile/by-code", promoterRefCode ? encodeURIComponent(promoterRefCode) : ""],
    enabled: !!promoterRefCode,
    retry: false,
  });
  const promoterReferralProfile = promoterProfile as PromoterReferralProfile | undefined;
  const promoterReferralSection: ReactNode = promoterReferralProfile ? (
    <div className="mb-8">
      <PromoterReferralCard promoter={promoterReferralProfile} />
    </div>
  ) : null;

  // Fetch user's active reservations
  const { data: userReservations, refetch: refetchReservations } = useQuery<Reservation[]>({
    queryKey: ["/api/reservations"],
    enabled: !!isAuthenticated,
  });

  // Fetch experience availability (including reservations)
  const { data: availabilityData, refetch: refetchAvailability } = useQuery<ExperienceAvailability>({
    queryKey: ["/api/experiences", experienceId, "availability"],
    enabled: !!experienceId,
  });

  // Check if user has an active reservation for this experience
  const userActiveReservation = userReservations?.find(
    (r: Reservation) => r.experienceId === experienceId && r.status === 'active'
  );

  // Reservation creation mutation
  const createReservationMutation = useMutation({
    mutationFn: async (reservationNotes?: string) => {
      const response = await apiRequest('POST', `/api/experiences/${experienceId}/reserve`, { reservationNotes });
      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Spot Reserved!",
        description: "Your spot has been temporarily reserved. Complete your booking to secure it.",
      });
      refetchReservations();
      refetchAvailability();
    },
    onError: (error: any) => {
      toast({
        title: "Reservation Failed",
        description: error.message || "Unable to reserve spot. Please try again.",
        variant: "destructive",
      });
    },
  });

  // Reservation conversion mutation
  const convertReservationMutation = useMutation({
    mutationFn: async (reservationId: string): Promise<ConvertReservationResponse> => {
      const response = await apiRequest('POST', `/api/reservations/${reservationId}/convert`);
      return response.json();
    },
    onSuccess: (data) => {
      // Redirect to payment page with the client secret
      window.location.href = `/checkout/${experienceId}?clientSecret=${data.clientSecret}&bookingId=${data.bookingId}`;
    },
    onError: (error: any) => {
      toast({
        title: "Conversion Failed",
        description: error.message || "Unable to convert reservation. Please try again.",
        variant: "destructive",
      });
    },
  });

  // Cancel reservation mutation
  const cancelReservationMutation = useMutation({
    mutationFn: async (reservationId: string) => {
      const response = await apiRequest('DELETE', `/api/reservations/${reservationId}`);
      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Reservation Cancelled",
        description: "Your spot reservation has been cancelled and is now available for others.",
      });
      refetchReservations();
      refetchAvailability();
    },
    onError: (error: any) => {
      toast({
        title: "Cancellation Failed",
        description: error.message || "Unable to cancel reservation. Please try again.",
        variant: "destructive",
      });
    },
  });

  // Countdown timer for active reservation
  const [timeRemaining, setTimeRemaining] = useState<string>("");

  useEffect(() => {
    if (!userActiveReservation) return;

    const updateCountdown = () => {
      const now = new Date().getTime();
      const expiry = new Date(userActiveReservation.expiresAt).getTime();
      const diff = expiry - now;

      if (diff <= 0) {
        setTimeRemaining("Expired");
        refetchReservations(); // Refresh to update status
      } else {
        const days = Math.floor(diff / (1000 * 60 * 60 * 24));
        const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        
        if (days > 0) {
          setTimeRemaining(`${days}d ${hours}h ${minutes}m`);
        } else if (hours > 0) {
          setTimeRemaining(`${hours}h ${minutes}m`);
        } else {
          setTimeRemaining(`${minutes}m`);
        }
      }
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 60000); // Update every minute

    return () => clearInterval(interval);
  }, [userActiveReservation, refetchReservations]);

  const handleCreateReservation = () => {
    createReservationMutation.mutate(undefined);
  };

  const handleConvertReservation = () => {
    if (userActiveReservation) {
      convertReservationMutation.mutate(userActiveReservation.id);
    }
  };

  const handleCancelReservation = () => {
    if (userActiveReservation) {
      cancelReservationMutation.mutate(userActiveReservation.id);
    }
  };

  // A shared discount link lands here, not on checkout — a recipient opens the
  // event, reads it, and decides. The token rides along to checkout, where the
  // server is the one that decides what it is worth.
  //
  // Declared above the loading and error returns below, not beside the markup
  // that uses it: a hook after a conditional return runs on some renders and
  // not others, which is exactly the "rendered more hooks than during the
  // previous render" crash.
  const discountToken = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('discount')
    : null;
  const withDiscount = (href: string) =>
    discountToken
      ? `${href}${href.includes('?') ? '&' : '?'}discount=${encodeURIComponent(discountToken)}`
      : href;

  // Say whether the link worked, and say it on this page rather than at
  // checkout. Someone who followed a friend's link and sees the ordinary price
  // with no explanation assumes the link was fake; someone told it has expired
  // can go back and ask for a new one.
  const { data: discountInfo } = useQuery<{
    ok: boolean;
    reason: string | null;
    summary?: string;
    discount?: { skuId?: string | null };
    spotsLeft?: number | null;
  }>({
    queryKey: ["/api/discount-links", discountToken],
    queryFn: async () => {
      const response = await fetch(`/api/discount-links/${encodeURIComponent(discountToken!)}`);
      return response.json();
    },
    enabled: !!discountToken,
    retry: false,
  });

  // Your own booking for this event, from the same list as Plan and My bookings.
  const myBookings = useMyBookings();
  const [ticketOpen, setTicketOpen] = useState(false);
  const [bookingSheetOpen, setBookingSheetOpen] = useState(false);
  const [ticketsShown, setTicketsShown] = useState(false);
  const bookingCardRef = useRef<HTMLDivElement>(null);

  // The address everyone shares is /e/<slug>; the old addresses move there.
  useEffect(() => {
    if (!experience) return;
    const canonical = `/e/${(experience as any).slug || experience.id}`;
    if (typeof window !== "undefined" && window.location.pathname !== canonical) {
      window.history.replaceState(window.history.state, "", `${canonical}${window.location.search}${window.location.hash}`);
    }
  }, [experience?.id, (experience as any)?.slug]);

  // The venue's own card and the event's photos, from the public event data.
  const { data: publicEvent } = useQuery<any>({
    queryKey: ["/api/e", (experience as any)?.slug || experience?.id, previewToken ?? ""],
    enabled: !!experience?.id,
    retry: false,
    queryFn: async () => {
      const key = (experience as any)?.slug || experience?.id;
      const res = await fetch(`/api/e/${encodeURIComponent(key)}${previewToken ? `?preview=${encodeURIComponent(previewToken)}` : ""}`, { headers: authHeaders() });
      return res.ok ? res.json() : null;
    },
  });

  if (error) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <div className="text-center">
            <p className="text-red-600 text-lg">Failed to load experience details.</p>
            <Link href="/">
              <Button className="mt-4">Back to Home</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <Skeleton className="w-full h-96 mb-8" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2">
              <Skeleton className="h-8 w-3/4 mb-4" />
              <Skeleton className="h-24 w-full mb-6" />
              <Skeleton className="h-64 w-full" />
            </div>
            <div>
              <Skeleton className="h-80 w-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!experience) {
    return (
      <div className="min-h-screen bg-white">
        <Navigation />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <div className="text-center">
            <p className="text-gray-600 text-lg">Experience not found.</p>
            <Link href="/">
              <Button className="mt-4">Back to Home</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Day-month order, as people in Barcelona and Amsterdam write it (61.6).
  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-GB", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  };

  // Format currency based on experience currency setting
  // DATA CONTRACT: Currency must come from experience.currency - never default to USD
  const formatCurrency = (amount: number | string, currency?: string | null) => {
    const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
    if (Number.isNaN(numAmount)) return 'Price TBA';
    if (numAmount === 0) return 'Free';
    if (numAmount < 0) return 'Price TBA';
    if (!currency) {
      console.warn('[DataContract] Currency missing - using experience.currency is required');
    }
    const currencyCode = (currency || 'EUR').toUpperCase();
    const symbols: Record<string, string> = {
      USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'C$', AUD: 'A$', CHF: 'CHF '
    };
    const symbol = symbols[currencyCode] || currencyCode + ' ';
    return `${symbol}${numAmount.toFixed(2)}`;
  };

  // Get pricing from ticket SKUs or fall back to legacy fields
  const ticketSkus = experience.ticketSkus || [];
  const hasMultipleTicketTypes = ticketSkus.length > 1;
  
  // Calculate effective price: lowest ticket price or legacy price
  const getEffectivePrice = (): { minPrice: number; maxPrice: number; hasRange: boolean } => {
    if (ticketSkus.length > 0) {
      const prices = ticketSkus
        .map((s: any) => Number(s.pricePerPerson))
        .filter((p: number) => !Number.isNaN(p) && p >= 0);
      if (prices.length > 0) {
        const minPrice = Math.min(...prices);
        const maxPrice = Math.max(...prices);
        return { minPrice, maxPrice, hasRange: minPrice !== maxPrice };
      }
    }
    // Fall back to legacy pricePerPerson or price
    const legacyPrice = (experience.pricePerPerson && parseFloat(experience.pricePerPerson as string) > 0)
      ? parseFloat(experience.pricePerPerson as string)
      : parseFloat(experience.price || '0');
    return { minPrice: legacyPrice, maxPrice: legacyPrice, hasRange: false };
  };
  
  const { minPrice: effectivePrice, hasRange: hasPriceRange } = getEffectivePrice();
  const formattedPrice = effectivePrice > 0 ? effectivePrice.toFixed(2) : '0.00';
  const isFreeExperience = effectivePrice === 0 && !ticketSkus.some((ticket: any) => (
    ticket.pricingMode === 'pwyw'
    || (ticket.pricingMode === 'combi' && Number(ticket.addonPrice || 0) > 0)
  ));

  // DATA CONTRACT: Get fixed deposit from ticketSkus.depositPerPerson or experience.depositAmount
  const depositAmount = (() => {
    if (ticketSkus.length > 0) {
      const deposits = ticketSkus.map((s: any) => s.depositPerPerson || 0).filter((d: number) => d > 0);
      if (deposits.length > 0) return Math.min(...deposits);
    }
    if (experience.depositAmount) {
      const parsed = parseFloat(String(experience.depositAmount));
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 0;
  })();

  const liveParticipantCount = experience?.currentParticipants || 0;
  const isMvgForming = isMvgStillForming(experience);
  const mvgSpotsNeeded = Math.max(
    0,
    (experience.minimumParticipants || experience.mvgMin || 0) - liveParticipantCount,
  );
  const spotsLeft = Math.max(0, (experience.maxParticipants || 0) - liveParticipantCount);
  const averageRating = experience.stats?.averageRating || 0;
  // The page stays: a past event is the organiser's track record and the thing
  // an attendee comes back to find. Only the transaction closes — and the
  // server refuses it too, so this is presentation, not the guard.
  // Closed when the event is over, or when a minimum group missed its deadline.
  const salesClosedMessage = experience ? bookingClosedMessage(experience as any) : null;
  const eventHasPassed = !!salesClosedMessage;
  const eventIsOver = experience ? hasExperiencePassed(experience) : false;
  // Between start and end the event is "Happening now" (66.21).
  const eventPhaseNow = experience ? eventPhase(experience as any) : null;
  const closedLabel = eventIsOver ? "Event ended" : eventPhaseNow === "happening" ? "Happening now" : "Sales closed";

  // ── Booking ──────────────────────────────────────────────────────────────
  const myBooking = myBookings.bookingFor(experience.id);
  const myStatus = myBooking ? participantStatus(myBooking, experience as any) : null;
  // Empty days ("Day 1" with nothing in it) are left out of the itinerary.
  const itineraryDays = (Array.isArray(experience.itinerary) ? experience.itinerary : []).filter((day: any) =>
    (Array.isArray(day?.timeSlots) && day.timeSlots.some((slot: any) => String(slot?.activity || slot?.description || "").trim()))
    || String(day?.description || "").trim());

  /** Book: on a phone the sheet with the tickets, on a laptop the tickets in the card. */
  function openBooking() {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
      setTicketsShown(true);
      bookingCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      setBookingSheetOpen(true);
    }
  }

  const ticketPicker = ticketSkus.length > 0 ? (
    <div className="mt-4 p-4 bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-800 rounded-xl border text-left" data-testid="ticket-options-section">
                      <h4 className="text-sm font-bold text-gray-800 dark:text-gray-200 mb-3 flex items-center">
                        <Ticket className="h-4 w-4 mr-2 text-primary" />
                        Choose Your Ticket
                      </h4>
                      <div className="space-y-3">
                        {ticketSkus.map((ticket: any, index: number) => {
                          const spotsAvailable = ticket.ticketCapacity - (ticket.soldCount || 0);
                          const ticketDeposit = ticket.depositPerPerson || experience.depositAmount || 0;
                          // Use sourceRoomId as unique ticket identifier (ticketSkus stored in JSON don't have separate id field)
                          const ticketId = ticket.id || ticket.sourceRoomId || `ticket-${index}`;
                          const isSelected = selectedTicketId === ticketId;
                          // Two different reasons a tier cannot be bought, kept
                          // apart. Folding them into one flag made a finished
                          // event with 36 spots free announce "Sold out" and
                          // "36 spots remaining" in the same panel — which reads
                          // as the page contradicting itself rather than as an
                          // event that is simply over.
                          const isSoldOut = spotsAvailable <= 0;
                          const isClosed = isSoldOut || eventHasPassed;
                          const selectedQuantity = Math.min(
                            Math.max(1, ticketQuantities[ticketId] || 1),
                            Math.max(1, spotsAvailable),
                          );
                          // A Combi-Ticket carries an optional extra. It is never
                          // pre-selected, and never more than one per attendee, so
                          // lowering the ticket count lowers the add-ons with it.
                          const addon = getTicketAddon(ticket);
                          const addonQuantity = addon
                            ? Math.min(addonQuantities[ticketId] ?? 0, selectedQuantity)
                            : 0;
                          const multiAddons = Array.isArray(ticket.addons);
                          const chosenAddons = (addonSelections[ticketId] || []).map(item => ({ ...item, quantity: Math.min(item.quantity, selectedQuantity) }));
                          const addonTotal = multiAddons
                            ? chosenAddons.reduce((sum, item) => sum + (getTicketAddons(ticket).find(option => option.id === item.id)?.unitPrice || 0) * item.quantity, 0)
                            : addon ? addon.unitPrice * addonQuantity : 0;
                          const orderTotal =
                            Number(ticket.pricePerPerson || 0) * selectedQuantity + addonTotal;
                          const checkoutHref =
                            `/checkout/${experience.id}?ticketSkuId=${ticketId}`
                            + `&quantity=${selectedQuantity}`
                            + `&addonQuantity=${multiAddons ? 0 : addonQuantity}`
                            + (multiAddons ? `&addons=${encodeURIComponent(JSON.stringify(chosenAddons))}` : "");
                          return (
                            <div 
                              key={ticketId}
                              className={`w-full p-4 rounded-lg border-2 transition-all duration-200 ${
                                isSoldOut
                                  ? 'border-gray-200 bg-gray-100 opacity-60 dark:border-gray-700 dark:bg-gray-800'
                                  : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800'
                              }`}
                              data-testid={`ticket-option-${index}`}
                            >
                              <div className="flex justify-between items-start mb-2">
                                <span className="font-semibold text-gray-900 dark:text-white">{ticket.ticketName}</span>
                                <span className="text-lg font-bold text-primary">{formatCurrency(ticket.pricePerPerson || 0, experience.currency)}</span>
                              </div>
                              <div className="text-xs text-gray-500 mb-3">per person</div>
                              <div className="flex items-center justify-between mb-3">
                                {(isClosed || !isMvgForming) && (
                                  <Badge
                                    variant={isSoldOut ? "destructive" : eventHasPassed ? "secondary" : spotsAvailable <= 3 ? "destructive" : "secondary"}
                                    className="text-xs"
                                    data-testid={`ticket-availability-${index}`}
                                  >
                                    {eventHasPassed
                                      ? closedLabel
                                      : isSoldOut
                                        ? 'Sold out'
                                        : `${spotsAvailable} ${spotsAvailable === 1 ? 'spot' : 'spots'} left`}
                                  </Badge>
                                )}
                                {ticketDeposit > 0 && !isClosed && (
                                  <div className="flex items-center text-xs text-green-600 font-medium">
                                    <Shield className="h-3 w-3 mr-1" />
                                    {formatCurrency(ticketDeposit, experience.currency)} deposit
                                  </div>
                                )}
                              </div>
                              {!isClosed && (
                                <div className="mb-3 flex items-center justify-between gap-3">
                                  <label
                                    htmlFor={`ticket-quantity-${index}`}
                                    className="text-sm font-medium text-gray-700 dark:text-gray-300"
                                  >
                                    Number of tickets
                                  </label>
                                  <Input
                                    id={`ticket-quantity-${index}`}
                                    type="number"
                                    min={1}
                                    max={spotsAvailable}
                                    value={selectedQuantity}
                                    onChange={(event) => {
                                      const nextQuantity = Math.min(
                                        spotsAvailable,
                                        Math.max(1, Number.parseInt(event.target.value, 10) || 1),
                                      );
                                      setTicketQuantities((current) => ({
                                        ...current,
                                        [ticketId]: nextQuantity,
                                      }));
                                    }}
                                    className="w-24"
                                    data-testid={`input-ticket-quantity-${index}`}
                                  />
                                </div>
                              )}
                              {/* Combi-Ticket add-on — the optional extra bought on
                                  top of this RSVP, never a second ticket. */}
                              {!isClosed && multiAddons && getTicketAddons(ticket).length > 0 && (
                                <div className="mb-3"><AddonChoicePicker sku={ticket} quantity={selectedQuantity} currency={experience.currency || "eur"}
                                  selections={chosenAddons} onChange={items => setAddonSelections(current => ({ ...current, [ticketId]: items }))} /></div>
                              )}
                              {!isSoldOut && addon && !multiAddons && (
                                <div
                                  className="mb-3 rounded-lg border border-primary/30 bg-primary/5 p-3"
                                  data-testid={`ticket-addon-${index}`}
                                >
                                  <label className="flex cursor-pointer items-start gap-3">
                                    <input
                                      type="checkbox"
                                      checked={addonQuantity > 0}
                                      onChange={(event) => {
                                        setAddonQuantities((current) => ({
                                          ...current,
                                          [ticketId]: event.target.checked ? selectedQuantity : 0,
                                        }));
                                      }}
                                      className="mt-0.5 h-4 w-4 accent-primary"
                                      data-testid={`checkbox-ticket-addon-${index}`}
                                    />
                                    <span className="flex-1">
                                      <span className="block text-sm font-medium text-gray-900 dark:text-white">
                                        Add {addon.name}
                                      </span>
                                      <span className="block text-xs text-gray-500 dark:text-gray-400">
                                        {formatCurrency(addon.unitPrice, experience.currency)} each · optional
                                      </span>
                                    </span>
                                  </label>

                                  {addonQuantity > 0 && selectedQuantity > 1 && (
                                    <div className="mt-3 flex items-center justify-between gap-3">
                                      <label
                                        htmlFor={`ticket-addon-quantity-${index}`}
                                        className="text-xs font-medium text-gray-700 dark:text-gray-300"
                                      >
                                        How many?
                                      </label>
                                      <Input
                                        id={`ticket-addon-quantity-${index}`}
                                        type="number"
                                        min={1}
                                        max={selectedQuantity}
                                        value={addonQuantity}
                                        onChange={(event) => {
                                          const next = Math.min(
                                            selectedQuantity,
                                            Math.max(0, Number.parseInt(event.target.value, 10) || 0),
                                          );
                                          setAddonQuantities((current) => ({
                                            ...current,
                                            [ticketId]: next,
                                          }));
                                        }}
                                        className="w-20"
                                        data-testid={`input-ticket-addon-quantity-${index}`}
                                      />
                                    </div>
                                  )}

                                  {addonQuantity > 0 && (
                                    <div
                                      className="mt-3 flex justify-between border-t border-primary/20 pt-2 text-xs font-medium text-gray-700 dark:text-gray-300"
                                      data-testid={`ticket-addon-total-${index}`}
                                    >
                                      <span>{addon.name} × {addonQuantity}</span>
                                      <span>{formatCurrency(addonTotal, experience.currency)}</span>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Explicit Book This Ticket CTA - Professional styling */}
                              <div className="mt-4">
                                {isClosed ? (
                                  <Button className="w-full h-12 bg-gray-200 text-gray-500 rounded-lg font-medium" size="lg" disabled data-testid={`button-soldout-ticket-${index}`}>
                                    {eventHasPassed ? (eventIsOver ? "Event has ended" : closedLabel) : "Sold Out"}
                                  </Button>
                                ) : isAuthenticated ? (
                                  <Link href={withDiscount(checkoutHref)}>
                                    <Button 
                                      className="w-full h-12 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 text-white rounded-lg shadow-md hover:shadow-lg transition-all font-semibold text-base" 
                                      size="lg"
                                      data-testid={`button-book-ticket-${index}`}
                                    >
                                      Book {selectedQuantity === 1 ? "Now" : `${selectedQuantity} Tickets`}
                                      {ticketDeposit > 0 && (
                                        <span className="ml-2 text-purple-200">
                                          · {formatCurrency(ticketDeposit * selectedQuantity, experience.currency)} deposit
                                        </span>
                                      )}
                                      {/* A free RSVP that took the add-on is no longer
                                          free — say so before the buyer clicks. */}
                                      {ticketDeposit <= 0 && addonQuantity > 0 && (
                                        <span className="ml-2 text-purple-200">
                                          · {formatCurrency(orderTotal, experience.currency)}
                                        </span>
                                      )}
                                    </Button>
                                  </Link>
                                ) : (
                                  <a href={`/login?returnTo=${encodeURIComponent(withDiscount(checkoutHref))}`}>
                                    <Button className="w-full h-12 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 text-white rounded-lg shadow-md hover:shadow-lg transition-all font-semibold text-base" size="lg" data-testid={`button-login-ticket-${index}`}>
                                      Sign In to Book
                                    </Button>
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {experience.requireMinimumParticipants && (
                        <p className="text-xs text-gray-500 mt-3 text-center bg-blue-50 dark:bg-blue-950 p-2 rounded" data-testid="mvg-contribution-note">
                          All tickets contribute equally to reaching the group minimum
                        </p>
                      )}
                    </div>
  ) : null;

  const depositBox = !eventHasPassed && depositAmount > 0 ? (
    <div className="mt-3 p-3 bg-blue-50 dark:bg-blue-950 rounded-lg border border-blue-200 dark:border-blue-800">
                      <div className="space-y-1 text-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-gray-600">Deposit:</span>
                          <span className="font-semibold text-gray-900" data-testid="text-deposit-amount">
                            {formatCurrency(depositAmount, experience.currency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-gray-600">Balance:</span>
                          <span className="font-semibold text-gray-900" data-testid="text-balance-amount">
                            {formatCurrency(effectivePrice - depositAmount, experience.currency)}
                          </span>
                        </div>
                        {experience.startDate && experience.balanceDueDays && (
                          <div className="flex items-center justify-between pt-1 border-t border-blue-200">
                            <span className="text-gray-600">Balance due:</span>
                            <span className="font-medium text-blue-700" data-testid="text-balance-due-date">
                              {new Date(new Date(experience.startDate).getTime() - (experience.balanceDueDays * 24 * 60 * 60 * 1000)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                            </span>
                          </div>
                        )}
                      </div>
                      
                      {experience.requireMinimumParticipants && (
                        <div className="mt-3 pt-3 border-t border-blue-200 dark:border-blue-700" data-testid="text-mvg-deposit-explanation">
                          <div className="flex items-start gap-2">
                            <Shield className="h-4 w-4 text-green-600 mt-0.5 flex-shrink-0" />
                            <div className="space-y-1.5">
                              <p className="text-xs font-medium text-green-700 dark:text-green-400">
                                Refundable deposit held until group minimum is reached
                              </p>
                              <ul className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
                                <li className="flex items-start gap-1.5" data-testid="text-mvg-refund-policy">
                                  <CheckCircle className="h-3 w-3 text-green-500 mt-0.5 flex-shrink-0" />
                                  <span>Full refund if minimum group size is not met</span>
                                </li>
                                <li className="flex items-start gap-1.5" data-testid="text-mvg-lock-policy">
                                  <CheckCircle className="h-3 w-3 text-green-500 mt-0.5 flex-shrink-0" />
                                  <span>Deposit locked and applied toward final balance once confirmed</span>
                                </li>
                                <li className="flex items-start gap-1.5" data-testid="text-stripe-protection">
                                  <Shield className="h-3 w-3 text-blue-500 mt-0.5 flex-shrink-0" />
                                  <span>Payments protected by Stripe</span>
                                </li>
                              </ul>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
  ) : null;

  const reservationBox = userActiveReservation ? (
    <div className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mb-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center">
                        <Timer className="h-4 w-4 text-blue-600 mr-2" />
                        <span className="font-medium text-blue-900 dark:text-blue-100">Spot Reserved</span>
                      </div>
                      <Badge variant="secondary" className="bg-blue-100 text-blue-800 dark:bg-blue-800 dark:text-blue-100">
                        {timeRemaining}
                      </Badge>
                    </div>
                    <p className="text-sm text-blue-700 dark:text-blue-300 mb-3">
                      Your spot expires in {timeRemaining}. Complete your booking to secure it!
                    </p>
                    <div className="flex gap-2">
                      <Button 
                        onClick={handleConvertReservation}
                        disabled={convertReservationMutation.isPending}
                        className="flex-1 bg-blue-600 hover:bg-blue-700"
                        size="sm"
                        data-testid="button-convert-reservation"
                      >
                        {convertReservationMutation.isPending ? "Converting..." : "Complete Booking"}
                      </Button>
                      <Button 
                        onClick={handleCancelReservation}
                        disabled={cancelReservationMutation.isPending}
                        variant="outline"
                        size="sm"
                        data-testid="button-cancel-reservation"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
  ) : null;

  const priceLine = (
    <div className="flex items-baseline gap-1" data-testid="text-price-line">
      {hasPriceRange && <span className="text-sm text-gray-500">From</span>}
      <span className="text-2xl font-bold text-gray-900" data-testid="text-price-per-person">
        {formatCurrency(effectivePrice, experience.currency)}
      </span>
      {effectivePrice > 0 && <span className="text-sm text-gray-500">per person</span>}
    </div>
  );

  /** The one main button, whatever state the event and the visitor are in. */
  const mainAction = (where: "card" | "bar" | "sheet") => {
    const big = "w-full py-5 text-base font-semibold";
    if (myBooking) {
      return (
        <Button className={big} size="lg" onClick={() => setTicketOpen(true)} data-testid={`button-view-ticket-${where}`}>
          <Ticket className="mr-2 h-5 w-5" /> View my ticket
        </Button>
      );
    }
    if (eventHasPassed) {
      return <Button className={big} size="lg" disabled data-testid={`button-closed-${where}`}>{closedLabel}</Button>;
    }
    if (userActiveReservation && isAuthenticated) {
      return (
        <Button className={big} size="lg" onClick={handleConvertReservation} disabled={convertReservationMutation.isPending} data-testid={`button-complete-booking-${where}`}>
          <Ticket className="mr-2 h-5 w-5" /> {convertReservationMutation.isPending ? "Processing..." : "Complete your booking"}
        </Button>
      );
    }
    if (spotsLeft <= 0 && (experience.maxParticipants || 0) > 0) {
      return <Button className={big} size="lg" disabled data-testid={`button-sold-out-${where}`}>Fully booked</Button>;
    }
    if (ticketSkus.length > 0) {
      if (where === "sheet") return null;
      return (
        <Button className={big} size="lg" onClick={openBooking} data-testid={`button-choose-ticket-${where}`}>
          <Ticket className="mr-2 h-5 w-5" /> {isAuthenticated ? "Book" : "Choose a ticket"}
        </Button>
      );
    }
    if (!isAuthenticated) {
      return (
        <a href={`/login?returnTo=${encodeURIComponent(withDiscount(`/checkout/${experience.id}`))}`} className="block">
          <Button className={big} size="lg" data-testid={`button-login-${where}`}>Sign in to book</Button>
        </a>
      );
    }
    return (
      <Link href={withDiscount(`/checkout/${experience.id}`)}>
        <Button className={big} size="lg" data-testid={`button-book-${where}`}>
          <Ticket className="mr-2 h-5 w-5" />
          {depositAmount > 0 ? `Book · ${formatCurrency(depositAmount, experience.currency)} deposit` : `Book · ${formatCurrency(effectivePrice, experience.currency)}`}
        </Button>
      </Link>
    );
  };

  const bookingPanel = myBooking ? (
    <div className="space-y-3" data-testid="booked-panel">
      <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
        <CheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        <div>
          <p className="font-bold text-emerald-900" data-testid="text-you-are-going">You're going</p>
          <p className="text-sm text-emerald-800" data-testid="text-booking-status">{myStatus?.label}</p>
        </div>
      </div>
      {mainAction("card")}
      <div className="flex gap-2">
        <Button variant="outline" className="flex-1" onClick={() => document.getElementById("event-chat")?.scrollIntoView({ behavior: "smooth" })} data-testid="button-open-chat">
          <MessageCircle className="mr-2 h-4 w-4" /> Chat
        </Button>
        <Button variant="outline" className="flex-1" onClick={() => setShowShareModal(true)} data-testid="button-invite-booked">
          <Rocket className="mr-2 h-4 w-4" /> Invite
        </Button>
      </div>
      <Link href={`/my-bookings?booking=${myBooking.id}`} className="block text-center text-sm text-gray-500 hover:text-gray-800" data-testid="link-manage-booking">
        Manage my booking
      </Link>
    </div>
  ) : (
    <div className="space-y-3" data-testid="book-panel">
      {priceLine}
      {eventHasPassed && (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600" data-testid="notice-event-has-passed">
          {salesClosedMessage}
        </div>
      )}
      {discountInfo && (
        <div
                      className={
                        discountInfo.ok
                          ? "mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
                          : "mb-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600"
                      }
                      data-testid="notice-discount-link"
                    >
                      {discountInfo.ok
                        ? discountBannerText({
                            summary: discountInfo.summary,
                            skuId: discountInfo.discount?.skuId,
                            ticketName: (experience?.ticketSkus as any[] | undefined)?.find(
                              (ticket: any, index: number) =>
                                (ticket.id || ticket.sourceRoomId || `ticket-${index}`) === discountInfo.discount?.skuId,
                            )?.ticketName,
                            spotsLeft: discountInfo.spotsLeft,
                          })
                        : discountInfo.reason}
                    </div>
      )}
      {mainAction("card")}
      {reservationBox}
      {/* The tickets, opened from Book; never all at once in the card. */}
      {ticketsShown && !eventHasPassed && ticketPicker}
      {ticketSkus.length === 0 && !eventHasPassed && isAuthenticated && experience.softHoldEnabled && !userActiveReservation && spotsLeft > 0 && (
        <Button
          onClick={handleCreateReservation}
          disabled={createReservationMutation.isPending}
          variant="outline"
          className="w-full border-primary text-primary hover:bg-primary hover:text-white"
          data-testid="button-reserve-spot"
        >
          <Timer className="mr-2 h-4 w-4" />
          {createReservationMutation.isPending ? "Reserving..." : `Hold a spot (${experience.softHoldDurationHours || 48}h)`}
        </Button>
      )}
      {depositBox}
      {isAuthenticated && experience.creatorId && (
        <EventAttendanceProgress creatorId={experience.creatorId} organiserName={creatorProfile?.displayName || undefined} className="text-left" />
      )}
      <ParticipantReferralPerkCard experience={experience} context="public" />
      <Button
        variant="ghost"
        className="w-full text-primary"
        onClick={() => setShowShareModal(true)}
        data-testid="button-boost-trip-detail"
        aria-label="Invite the Squad"
      >
        <Rocket className="mr-2 h-4 w-4" /> Invite the squad
      </Button>
      {!eventHasPassed && (
        <p className="text-center text-xs text-gray-500" data-testid="text-booking-reassurance">
          {[
            !isFreeExperience ? "Secure payment with Stripe" : null,
            experience.requireMinimumParticipants ? "refunded if the group doesn't form" : null,
            (() => {
              const startsAt = eventStartsAt(experience as any);
              return startsAt && startsAt.getTime() - Date.now() > 24 * 60 * 60 * 1000 ? "free cancellation up to 24h before" : null;
            })(),
          ].filter(Boolean).join(" · ")}
        </p>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-white pb-24 lg:pb-0">
      <Navigation />

      {/* A pending event: only its organiser, an admin or a preview link sees it. */}
      {(experience.status === "pending" || experience.status === "pending_approval") && (
        <div className={previewToken ? "border-b border-yellow-200 bg-yellow-50" : "border-b border-blue-200 bg-blue-50"} data-testid={previewToken ? "preview-banner" : "status-banner-pending"}>
          <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 text-sm font-medium sm:px-6 lg:px-8">
            <AlertCircle className={previewToken ? "h-4 w-4 text-yellow-700" : "h-4 w-4 text-blue-700"} />
            <span className={previewToken ? "text-yellow-900" : "text-blue-900"}>
              {previewToken
                ? "Preview: this event is waiting for approval and not public yet."
                : "This event is waiting for approval. It's not visible to the public yet."}
            </span>
          </div>
        </div>
      )}
      
      {/* Hero — a square cover with the details beside it. The full-bleed crop
          this replaces threw away most of a portrait photo and then set the
          title on top of whatever survived. The lifecycle state that used to be
          a gradient across the image is a card here, where it can be read. */}
      <div className="border-b bg-white">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-[minmax(0,360px)_1fr] lg:gap-12">
            {/* Cover */}
            <div className="aspect-square w-full overflow-hidden rounded-2xl bg-gray-100 shadow-sm">
              <img
                src={normalizeImageUrl(experience.coverImageUrl) || "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&h=1200"}
                alt={experience.title}
                className={`h-full w-full object-cover ${experience.lifecycleStatus === 'cancelled' ? 'grayscale opacity-70' : ''}`}
                data-testid="img-experience-cover"
              />
            </div>

            {/* Details */}
            <div className="flex flex-col">
              <div className="mb-4 flex items-start justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className="bg-primary/10 text-primary">
                    {eventCategoryLabel(experience) || "Experience"}
                  </Badge>
                  {/* Lifecycle status badge - single source of truth */}
                  {experience.lifecycleStatus === 'forming' && (
                    <Badge className="bg-amber-100 text-amber-800 border-amber-200" data-testid="lifecycle-badge-forming">
                      <Shield className="h-3 w-3 mr-1" />
                      Forming
                    </Badge>
                  )}
                  {experience.lifecycleStatus === 'confirmed' && experience.requireMinimumParticipants && (
                    <Badge className="bg-green-100 text-green-800 border-green-200" data-testid="lifecycle-badge-confirmed">
                      <CheckCircle className="h-3 w-3 mr-1" />
                      Confirmed
                    </Badge>
                  )}
                  {myBooking && experience.lifecycleStatus !== 'cancelled' && (
                    <Badge className="bg-emerald-600 text-white" data-testid="badge-you-are-going">
                      <CheckCircle className="h-3 w-3 mr-1" />
                      Going
                    </Badge>
                  )}
                  {experience.lifecycleStatus === 'cancelled' && (
                    <Badge className="bg-red-100 text-red-800 border-red-200" data-testid="lifecycle-badge-cancelled">
                      <AlertCircle className="h-3 w-3 mr-1" />
                      Cancelled
                    </Badge>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button variant="outline" size="sm">
                    <Heart className="h-4 w-4 mr-2" />
                    Save
                  </Button>
                  <ShareButton experienceId={experience.id} />
                </div>
              </div>

              <h1 className="text-3xl font-bold text-gray-900 md:text-4xl lg:text-5xl">
                {experience.title}
              </h1>

              <div className="mt-3 flex items-center space-x-1">
                <Star className="h-4 w-4 text-yellow-400 fill-current" />
                <span className="text-sm font-medium">{averageRating.toFixed(1)}</span>
                <span className="text-sm text-gray-500">({experience.reviews?.length || 0} reviews)</span>
              </div>

              <div className="mt-6 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-gray-50">
                    <Calendar className="h-5 w-5 text-gray-700" />
                  </div>
                  <div>
                    {/* One start and end, in the event's own city time (66.21). */}
                    <p className="font-medium text-gray-900" data-testid="text-event-when">
                      {formatEventWhen(experience as any) || 'TBD'}
                    </p>
                    <p className="text-sm text-gray-600">
                      {cityOfEvent(experience as any) ? `${cityOfEvent(experience as any)} time` : 'Local time'}
                      {eventPhaseNow && eventPhaseNow !== "upcoming" && (
                        <span
                          className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${eventPhaseNow === "happening" ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-700"}`}
                          data-testid="badge-event-phase"
                        >
                          {EVENT_PHASE_LABEL[eventPhaseNow]}
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-gray-50">
                    <MapPin className="h-5 w-5 text-gray-700" />
                  </div>
                  <div>
                    {/* The venue by name once it accepted (66.34k): the
                        address alone did not say where people are going. */}
                    {(experience as any).venue && (
                      <p className="font-semibold text-gray-900" data-testid="hero-venue-name">{(experience as any).venue}</p>
                    )}
                    <AddressLink
                      address={experience.location}
                      name={(experience as any).venue || undefined}
                      showIcon={false}
                      className={(experience as any).venue ? "text-sm text-gray-600" : "font-medium text-gray-900"}
                      data-testid="hero-address-link"
                    />
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-gray-50">
                    <Users className="h-5 w-5 text-gray-700" />
                  </div>
                  <p className="font-medium text-gray-900" data-testid="hero-participant-count">
                    {eventIsOver
                      ? `${liveParticipantCount} ${liveParticipantCount === 1 ? "person" : "people"} joined`
                      : isMvgForming
                      ? formatMvgParticipantCount(liveParticipantCount, experience.minimumParticipants || experience.mvgMin || 0, false)
                      : formatCapacityParticipantCount(liveParticipantCount, experience.maxParticipants)}
                  </p>
                </div>
              </div>

              {/* FORMING — the "help us make it happen" call to action */}
              {!eventHasPassed && experience.lifecycleStatus === 'forming' && experience.requireMinimumParticipants && (() => {
                // liveParticipantCount comes from the live booking count (getMVGProgress) — not the stale DB column
                const liveCurrent = liveParticipantCount;
                const liveMin = experience.minimumParticipants ?? experience.mvgMin ?? 1;
                const pct = Math.min(Math.round((liveCurrent / liveMin) * 100), 99);
                const needed = Math.max(0, liveMin - liveCurrent);
                return (
                  <div
                    className="mt-6 rounded-xl bg-violet-50 p-5 border border-violet-200"
                    data-testid="hero-forming-overlay"
                  >
                    <div className="mb-3 h-2 w-full overflow-hidden rounded-full bg-violet-200">
                      <div className="h-full rounded-full bg-violet-500" style={{ width: `${pct}%` }} />
                    </div>
                    <p className="text-lg font-black leading-tight text-violet-900 sm:text-xl">
                      {needed === 1
                        ? '🔥 Just 1 more person to make this real!'
                        : needed <= 3
                        ? `🔥 Just ${needed} more people to make this real!`
                        : needed <= 6
                        ? `⚡ ${needed} more people needed to confirm this experience!`
                        : `👥 ${needed} more people needed to make this happen!`}
                    </p>
                  </div>
                );
              })()}

              {/* CONFIRMED */}
              {/* After the event (66.34f): it has ended, with the final count,
                  and no booking, cancellation or deposit text. */}
              {eventIsOver && experience.lifecycleStatus !== 'cancelled' ? (
                <div
                  className="mt-6 flex items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 p-5"
                  data-testid="hero-ended-overlay"
                >
                  <CheckCircle className="h-5 w-5 shrink-0 text-gray-500" />
                  <div>
                    <p className="text-sm font-bold text-gray-900">This event has ended</p>
                    <p className="text-xs text-gray-600">
                      {liveParticipantCount > 0
                        ? `${liveParticipantCount} ${liveParticipantCount === 1 ? "person" : "people"} joined`
                        : "Nobody joined this event"}
                    </p>
                  </div>
                </div>
              ) : experience.lifecycleStatus === 'confirmed' && experience.requireMinimumParticipants && (
                <div
                  className="mt-6 flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5"
                  data-testid="hero-confirmed-overlay"
                >
                  <CheckCircle className="h-5 w-5 shrink-0 text-emerald-600" />
                  <div>
                    <p className="text-sm font-bold text-emerald-900">Group confirmed: this experience is happening!</p>
                    <p className="text-xs text-emerald-700">
                      The minimum group is reached, so it goes ahead.
                    </p>
                  </div>
                </div>
              )}

              {/* CANCELLED */}
              {experience.lifecycleStatus === 'cancelled' && (
                <div
                  className="mt-6 flex items-center gap-3 rounded-xl border border-gray-300 bg-gray-100 p-5"
                  data-testid="hero-cancelled-overlay"
                >
                  <AlertCircle className="h-6 w-6 shrink-0 text-gray-500" />
                  <div>
                    <p className="font-bold text-gray-900">Experience Cancelled</p>
                    <p className="text-xs text-gray-600">
                      {experience.cancellationReason || 'Minimum group size was not reached by the deadline'}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2">
            {/* Where — an address is only useful if you can find it. */}
            {experience.location && (
              <div className="mb-8">
                <h2 className="text-2xl font-semibold mb-4">Where</h2>
                {isCreator && experience.status !== 'cancelled' && (
                  <WaitingForVenueBadge experienceId={experience.id} withName className="mb-2" />
                )}
                {(experience as any).venue && (
                  <p className="mb-1 font-semibold text-gray-900" data-testid="where-venue-name">{(experience as any).venue}</p>
                )}
                <AddressLink
                  address={experience.location}
                  name={(experience as any).venue || undefined}
                  className="mb-3 text-gray-600"
                />
                <LocationMap
                  name={(experience as any).venue || undefined}
                  address={experience.location}
                />
              </div>
            )}

            <div className="mb-6">
              {/* Social Proof Avatar Gallery — real confirmed participants */}
              <div className="mt-4 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-100 dark:border-gray-700" data-testid="social-proof-section">
                <SocialProofGallery experienceId={experience.id} />
              </div>
            </div>


            {/* Social-First Discovery Section */}
            <Card className="mb-8 border-primary/20 bg-gradient-to-r from-primary/5 to-purple-600/5">
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  <span className="flex items-center">
                    <Users className="h-5 w-5 mr-2 text-primary" />
                    {eventIsOver
                      ? `People who joined (${liveParticipantCount})`
                      : experience.requireMinimumParticipants
                      ? `Meet Other Participants (${isMvgForming
                          ? formatMvgParticipantCount(liveParticipantCount, experience.minimumParticipants || experience.mvgMin || 0, false)
                          : formatCapacityParticipantCount(liveParticipantCount, experience.maxParticipants)})`
                      : `Meet Other Participants (${liveParticipantCount} joined)`}
                  </span>
                  {!eventHasPassed && (
                    <div className="flex items-center space-x-2">
                      <Badge variant="secondary" className="text-primary border-primary/20">
                        {isMvgForming ? `${mvgSpotsNeeded} more needed` : `${spotsLeft} spots left`}
                      </Badge>
                    </div>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-6">
                  {/* Join the Community Before Booking: only while booking is open */}
                  {!eventHasPassed && (
                  <div className="bg-white/50 border border-primary/10 rounded-lg p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <h3 className="font-semibold text-gray-900 mb-2">Connect Before You Book</h3>
                        <p className="text-sm text-gray-600 mb-3">
                          Join our pre-experience community to meet other participants, share intentions,
                          and start building connections before the experience begins.
                        </p>
                        <div className="flex flex-wrap gap-2 text-xs text-gray-500 mb-3">
                          <span className="flex items-center">
                            <MessageCircle className="w-3 h-3 mr-1" />
                            Group chat
                          </span>
                          <span className="flex items-center">
                            <Coffee className="w-3 h-3 mr-1" />
                            Virtual meetups
                          </span>
                          <span className="flex items-center">
                            <UserPlus className="w-3 h-3 mr-1" />
                            Connect individually
                          </span>
                        </div>
                      </div>
                      <div className="ml-4">
                        <SimpleSmartButton 
                          action="join_community"
                          size="sm" 
                          className="btn-gradient"
                        >
                          Join Community
                        </SimpleSmartButton>
                      </div>
                    </div>
                  </div>
                  )}

                  {isCreator && <TicketRegistrationBreakdown rows={experience.ticketRegistrations} />}
                  {/* Current Participants */}
                  {liveParticipantCount > 0 ? (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <h4 className="font-medium text-gray-900">
                          Current Participants ({liveParticipantCount})
                        </h4>
                        <Link href="/community-hub">
                          <Button variant="outline" size="sm" data-testid="button-join-hub">
                            <MessageCircle className="w-4 h-4 mr-2" />
                            Join Hub
                          </Button>
                        </Link>
                      </div>
                      
                      {/* Conditional rendering based on showParticipantList privacy toggle */}
                      {experience.showParticipantList ? (
                        // Show full participant list when privacy setting allows
                        <div className="space-y-4">
                          <ParticipantAvatars 
                            participants={Array.isArray(participants) ? participants as Array<{userId?: string; firstName?: string; lastName?: string; profileImageUrl?: string; displayName?: string;}> : []}
                            maxDisplay={8}
                            totalCount={liveParticipantCount}
                          />
                          
                          {canViewParticipants && participantsLoading ? (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                              {Array.from({ length: 4 }).map((_, index) => (
                                <div key={index} className="bg-white border border-gray-200 rounded-lg p-3">
                                  <div className="flex items-center space-x-3">
                                    <Skeleton className="w-10 h-10 rounded-full" />
                                    <div className="flex-1">
                                      <Skeleton className="h-4 w-24 mb-2" />
                                      <Skeleton className="h-3 w-32" />
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <ParticipantList 
                              participants={Array.isArray(participants) ? participants : []}
                              showList={true}
                              totalCount={liveParticipantCount}
                              isLoading={canViewParticipants && participantsLoading}
                            />
                          )}
                        </div>
                      ) : (
                        // Show only count and basic info when privacy setting is disabled
                        <div className="text-center py-6" data-testid="participants-privacy-message">
                          <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-4">
                            <Users className="h-8 w-8 text-primary" />
                          </div>
                          <h4 className="font-semibold text-gray-900 mb-2">
                            {liveParticipantCount} People Joined
                          </h4>
                          <p className="text-gray-600 text-sm mb-4">
                            {eventHasPassed
                              ? "Participant details are private for this experience."
                              : "Participant details are private for this experience, but you can still join the community and connect after booking."}
                          </p>
                          {!eventHasPassed && <div className="flex justify-center">
                            <SimpleSmartButton 
                              action="join_community"
                              size="sm" 
                              className="btn-gradient"
                              data-testid="button-join-community-private"
                            >
                              Join Community
                            </SimpleSmartButton>
                          </div>}
                        </div>
                      )}
                    </div>
                  ) : eventHasPassed ? (
                    <p className="py-6 text-center text-sm text-gray-600" data-testid="participants-none-ended">
                      Nobody joined this event.
                    </p>
                  ) : (
                    <div className="text-center py-8">
                      <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Users className="h-8 w-8 text-primary" />
                      </div>
                      <h3 className="font-semibold text-gray-900 mb-2">Be the First to Join!</h3>
                      <p className="text-gray-600 mb-4">
                        Start building the community for this transformational experience.
                      </p>
                      <div className="flex justify-center">
                        <SimpleSmartButton 
                          action="join_community"
                          size="sm" 
                          className="btn-gradient"
                          data-testid="button-join-community-first"
                        >
                          Join Community
                        </SimpleSmartButton>
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Description */}
            <div className="mb-8">
              <h2 className="text-2xl font-semibold mb-4">About this Experience</h2>
              <p className="whitespace-pre-wrap text-gray-700 leading-relaxed">
                {experience.description || experience.shortDescription}
              </p>
            </div>

            {/* Enhanced Participant Interactions */}
            <div className="mb-8" id="event-chat" data-testid="event-chat-section">
              {isAuthenticated && (myBooking || isCreator || user?.role === "admin") ? (
                <ParticipantInteractions 
                  experienceId={experience.id}
                  isCreator={experience.creatorId === user?.id}
                />
              ) : (
                <ChatTeaser
                  experienceId={experience.id}
                  onBook={eventHasPassed ? undefined : openBooking}
                  bookLabel={eventHasPassed ? "Booking is closed" : "Book to join the chat"}
                />
              )}
            </div>

            {/* Itinerary */}
            {itineraryDays.length > 0 && (
              <Card className="mb-8" data-testid="itinerary-section">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Calendar className="h-5 w-5 mr-2 text-primary" />
                    Itinerary
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-6">
                    {itineraryDays.map((day: any, dayIndex: number) => (
                      <div key={dayIndex} className="border rounded-lg overflow-hidden" data-testid={`itinerary-day-${dayIndex + 1}`}>
                        <div className="bg-primary/10 px-4 py-3 flex items-center">
                          <div className="flex-shrink-0 w-10 h-10 bg-primary text-white rounded-full flex items-center justify-center text-sm font-bold mr-3">
                            {day.day || dayIndex + 1}
                          </div>
                          <h4 className="font-semibold text-lg text-gray-900">
                            {day.title || `Day ${day.day || dayIndex + 1}`}
                          </h4>
                        </div>
                        <div className="p-4">
                          {day.timeSlots && Array.isArray(day.timeSlots) && day.timeSlots.length > 0 ? (
                            <div className="space-y-3">
                              {day.timeSlots.map((slot: any, slotIndex: number) => (
                                <div key={slotIndex} className="flex items-start" data-testid={`itinerary-slot-${dayIndex + 1}-${slotIndex + 1}`}>
                                  <div className="flex items-center text-sm text-gray-500 w-20 flex-shrink-0">
                                    <Clock className="h-4 w-4 mr-1" />
                                    {slot.time || slot.startTime || '—'}
                                  </div>
                                  <div className="flex-1">
                                    <p className="text-gray-800">{slot.activity || slot.description || 'Activity'}</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : day.description ? (
                            <p className="whitespace-pre-wrap text-gray-600">{day.description}</p>
                          ) : (
                            <p className="text-gray-500 italic">Activities to be announced</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Venue details: the venue's own card (its map is the one above). */}
            {publicEvent?.venue && (
              <div className="mb-8" data-testid="venue-details-section">
                <VenueInfoCard venue={publicEvent.venue} showMap={false} />
              </div>
            )}

            {/* Amenities Section */}
            {experience.amenities && Array.isArray(experience.amenities) && experience.amenities.length > 0 && (
              <Card className="mb-8">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Coffee className="h-5 w-5 mr-2 text-primary" />
                    What's Included
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {experience.amenities.map((amenity: any, index: number) => (
                      <Badge 
                        key={amenity.id || index} 
                        variant="secondary" 
                        className="px-3 py-1"
                        data-testid={`badge-amenity-${index}`}
                      >
                        {readableCode(amenity)}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Professional Services Section */}
            {experience.services && Array.isArray(experience.services) && experience.services.length > 0 && (
              <Card className="mb-8">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Briefcase className="h-5 w-5 mr-2 text-primary" />
                    Professional Services
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {experience.services.map((service: any, index: number) => (
                      <Badge 
                        key={service.id || index} 
                        variant="secondary" 
                        className="px-3 py-1"
                        data-testid={`badge-service-${index}`}
                      >
                        {readableCode(service)}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Rooms / Accommodation Section */}
            {experience.rooms && Array.isArray(experience.rooms) && experience.rooms.length > 0 && (
              <Card className="mb-8">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Users className="h-5 w-5 mr-2 text-primary" />
                    Accommodation Options
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {experience.rooms.map((room: any, index: number) => {
                      // Look up the ticketSku that corresponds to this room
                      const matchingSku = ticketSkus.find((sku: any) => sku.sourceRoomId === room.id);
                      const roomPrice = matchingSku?.pricePerPerson || room.pricePerPerson || effectivePrice || experience.price;
                      const roomDeposit = matchingSku?.depositPerPerson || room.depositPerPerson || 0;
                      const roomSoldCount = matchingSku?.soldCount || room.soldCount || 0;
                      const roomAvailable = ((room.quantity || 1) * (room.capacity || 1)) - roomSoldCount;
                      const isSoldOut = roomAvailable <= 0 || eventHasPassed;
                      // Kept as one flag here: the room block has no
                      // spots-remaining line to contradict, only a disabled
                      // control, so there is nothing to tell apart.

                      const skuId = matchingSku?.id || room.id;
                      const isSelected = selectedTicketId === skuId;
                      
                      return (
                        <button
                          type="button"
                          key={room.id || index}
                          onClick={() => !isSoldOut && setSelectedTicketId(skuId)}
                          disabled={isSoldOut}
                          className={`w-full text-left border rounded-lg p-4 transition-all duration-200 ${
                            isSelected
                              ? 'border-primary bg-primary/5 ring-2 ring-primary/20'
                              : isSoldOut
                              ? 'border-gray-200 bg-gray-100 opacity-60 cursor-not-allowed'
                              : 'border-gray-200 hover:border-primary/50 cursor-pointer'
                          }`}
                          data-testid={`room-card-${index}`}
                        >
                          <div className="flex justify-between items-start mb-2">
                            <div className="flex items-center gap-2">
                              <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                                isSelected 
                                  ? 'border-primary bg-primary' 
                                  : 'border-gray-300'
                              }`}>
                                {isSelected && <CheckCircle className="h-3 w-3 text-white" />}
                              </div>
                              <h4 className="font-semibold text-gray-900" data-testid={`text-room-name-${index}`}>
                                {room.name || room.roomName || `Room ${index + 1}`}
                              </h4>
                            </div>
                            <Badge variant="outline" data-testid={`badge-room-capacity-${index}`}>
                              {room.capacity || 1} {(room.capacity || 1) === 1 ? 'person' : 'people'}
                            </Badge>
                          </div>
                          {room.notes && (
                            <p className="text-sm text-gray-600 mb-2 ml-6" data-testid={`text-room-notes-${index}`}>
                              {room.notes}
                            </p>
                          )}
                          <div className="flex justify-between items-center mt-3 pt-3 border-t ml-6">
                            <span className="text-sm text-gray-500">Price per person</span>
                            <span className="font-bold text-primary" data-testid={`text-room-price-${index}`}>
                              {formatCurrency(roomPrice, experience.currency)}
                            </span>
                          </div>
                          {roomDeposit > 0 && (
                            <div className="flex justify-between items-center mt-1 ml-6">
                              <span className="text-sm text-gray-500">Deposit</span>
                              <span className="text-sm font-medium text-gray-700" data-testid={`text-room-deposit-${index}`}>
                                {formatCurrency(roomDeposit, experience.currency)}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between items-center mt-1 ml-6">
                            <span className="text-sm text-gray-500">Available</span>
                            <span className={`text-sm ${isSoldOut ? 'text-red-600 font-medium' : 'text-gray-700'}`} data-testid={`text-room-available-${index}`}>
                              {isSoldOut ? 'Sold out' : isMvgForming ? 'Available' : `${roomAvailable} spots available`}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Creator Profile Section - Always show when we have a creatorId */}
            {experience.creatorId && (
              <div className="mb-8">
                <h2 className="mb-4 text-2xl font-semibold">Your Host</h2>
                <CreatorProfileCard
                  creator={{
                    id: experience.creatorId,
                    displayName:
                      creatorProfile?.displayName ||
                      [creatorProfile?.firstName, creatorProfile?.lastName].filter(Boolean).join(" ") ||
                      "Experience Host",
                    bio: creatorProfile?.bio || undefined,
                    avatarUrl:
                      normalizeImageUrl(creatorProfile?.profilePhoto || creatorProfile?.profileImageUrl || "") ||
                      undefined,
                    baseLocation: creatorProfile?.location || undefined,
                    expertise: creatorProfile?.expertiseTags || [],
                    socialLink: creatorProfile?.socialLink || null,
                    brandKitSquareUrl: creatorProfile?.brandKitSquareUrl || null,
                  }}
                  variant="compact"
                />
              </div>
            )}

            {/* Reviews of this event, and the organiser's standing. Below the
                threshold neither shows a number. */}
            <div className="mb-8 space-y-4">
              {/* Turnout sits with the reviews because it answers the same
                  question from the other side: reviews say what people thought,
                  this says how many actually came. Excludes this event, which
                  has not happened yet. */}
              <OrganiserTurnout
                creatorId={experience.creatorId}
                excludeExperienceId={experience.id}
              />
              <ReviewSummary
                endpoint={`/api/users/${experience.creatorId}/reviews`}
                title="Reviews of this organiser"
                canReply={user?.id === experience.creatorId}
                emptyText="This organiser has no reviews yet."
              />
            </div>
            {/* Reviews */}
            {experience.reviews && experience.reviews.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Reviews ({experience.reviews.length})</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-6">
                    {experience.reviews.slice(0, 3).map((review: any) => (
                      <div key={review.id} className="border-b pb-4 last:border-b-0">
                        <div className="flex items-center space-x-2 mb-2">
                          <div className="flex text-yellow-400">
                            {[...Array(5)].map((_, i) => (
                              <Star 
                                key={i} 
                                className={`h-4 w-4 ${i < review.rating ? 'fill-current' : ''}`} 
                              />
                            ))}
                          </div>
                          <span className="text-sm text-gray-500">
                            {new Date(review.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        <p className="text-gray-700">{review.comment}</p>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* The event's photos. */}
            {Array.isArray(publicEvent?.gallery) && publicEvent.gallery.length > 0 && (
              <div className="mb-8" data-testid="event-gallery-section">
                <h2 className="mb-4 text-2xl font-semibold">Photos</h2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {[...publicEvent.gallery].sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0)).map((photo: any) => (
                    <img key={photo.id || photo.imageUrl} src={photo.imageUrl} alt={photo.caption || ""} loading="lazy" className="aspect-video w-full rounded-lg object-cover" />
                  ))}
                </div>
              </div>
            )}

            {/* Participant Roles Section */}
            {participantRoles && Array.isArray(participantRoles) && participantRoles.length > 0 && (
              <Card className="mb-8">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <UserPlus className="h-5 w-5 mr-2 text-primary" />
                    Participant Roles & Contributions
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {Array.isArray(participantRoles) ? participantRoles.map((role: any) => {
                      const assignment = Array.isArray(roleAssignments)
                        ? roleAssignments.find((item: any) => item.roleId === role.id)
                        : undefined;
                      const status = assignment?.status === "applied" ? "pending" : assignment?.status;
                      const isFull = (role.currentCount || 0) >= (role.maxCount || 1);
                      return (
                      <div key={role.id} className="border rounded-lg p-4 hover:border-primary/30 transition-colors">
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex-1">
                            <h4 className="font-semibold text-gray-900" data-testid={`text-role-name-${role.id}`}>
                              {role.name}
                            </h4>
                            <p className="text-sm text-gray-600 mb-2" data-testid={`text-role-description-${role.id}`}>
                              {role.description}
                            </p>
                          </div>
                          <Badge variant="secondary" className="ml-2" data-testid={`badge-role-capacity-${role.id}`}>
                            {role.currentCount || 0}/{role.maxCount} filled
                          </Badge>
                        </div>
                        
                        {role.requirements && role.requirements.length > 0 && (
                          <div className="mb-3">
                            <p className="text-xs font-medium text-gray-700 mb-1">Required Skills:</p>
                            <div className="flex flex-wrap gap-1">
                              {role.requirements.map((skill: string) => (
                                <Badge key={skill} variant="outline" className="text-xs" data-testid={`badge-required-skill-${skill}-${role.id}`}>
                                  {skill}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        )}
                        
                        {role.benefits && role.benefits.length > 0 && (
                          <div className="mb-3">
                            <p className="text-xs font-medium text-gray-700 mb-1">Benefits:</p>
                            <ul className="text-xs text-gray-600 list-disc list-inside">
                              {role.benefits.map((benefit: string, index: number) => (
                                <li key={index} data-testid={`text-role-benefit-${index}-${role.id}`}>{benefit}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        
                        {!isCreator && (
                          <Button 
                            size="sm" 
                            variant="outline" 
                            className="w-full mt-2"
                            data-testid={`button-apply-role-${role.id}`}
                            disabled={isFull || status === "pending" || status === "confirmed" || applyForRole.isPending}
                            onClick={() => isAuthenticated
                              ? applyForRole.mutate(role.id)
                              : setLocation(`/login?next=${encodeURIComponent(`/experience/${experience.slug || experience.id}`)}`)}
                          >
                            {status === "confirmed"
                              ? "Role Confirmed"
                              : status === "pending"
                                ? "Application Pending"
                                : isFull
                                  ? "Role Full"
                                  : applyForRole.isPending
                                    ? "Applying..."
                                    : isAuthenticated ? "Apply for Role" : "Sign in to Apply"}
                          </Button>
                        )}
                      </div>
                    )}) : null}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Staff & Facilitator Roles Section (from experience.roles) */}
            {experience.roles && Array.isArray(experience.roles) && experience.roles.length > 0 && (
              <Card className="mb-8">
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Users className="h-5 w-5 mr-2 text-primary" />
                    Staff & Facilitators
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {experience.roles.map((role: any, index: number) => (
                      <div 
                        key={role.id || index} 
                        className="border rounded-lg p-4 hover:border-primary/30 transition-colors"
                        data-testid={`staff-role-card-${index}`}
                      >
                        <div className="flex items-start justify-between mb-2">
                          <div className="flex-1">
                            <h4 className="font-semibold text-gray-900" data-testid={`text-staff-role-name-${index}`}>
                              {role.name || role.title || `Role ${index + 1}`}
                            </h4>
                            {role.description && (
                              <p className="text-sm text-gray-600 mt-1" data-testid={`text-staff-role-description-${index}`}>
                                {role.description}
                              </p>
                            )}
                          </div>
                          {role.type && (
                            <Badge variant="outline" className="ml-2" data-testid={`badge-staff-role-type-${index}`}>
                              {role.type}
                            </Badge>
                          )}
                        </div>
                        {role.assignedTo && (
                          <div className="mt-2 pt-2 border-t">
                            <p className="text-xs text-gray-500">Assigned to: <span className="font-medium text-gray-700">{role.assignedTo}</span></p>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* The event's content library.
                Signed-in only: what a given account may see is decided by the
                licence each upload carries, and there is no such decision to
                make for an anonymous visitor. The organiser gets the scope
                picker; everyone else uploads to the event's moments and keeps
                the commercial-reuse switch to themselves. */}
            {isAuthenticated && (
              <div className="mb-8">
                <EventContentLibrary
                  experienceId={experience.id}
                  canSetScope={isCreator}
                />
              </div>
            )}


            {promoterReferralSection as any}

            {/* Terms & Conditions */}
            {(experience.termsAndConditions || experience.termsDocumentUrl) && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <FileText className="h-5 w-5 mr-2 text-primary" />
                    Terms &amp; Conditions
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {experience.termsAndConditions && (
                    <p className="whitespace-pre-wrap text-sm text-gray-700">
                      {experience.termsAndConditions}
                    </p>
                  )}
                  {experience.termsDocumentUrl && (
                    <div className="space-y-3">
                      <a
                        href={experience.termsDocumentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
                        data-testid="link-terms-document"
                      >
                        <FileText className="h-4 w-4" />
                        Open Terms &amp; Conditions document
                      </a>
                      {/\.pdf(\?|$)/i.test(experience.termsDocumentUrl) && (
                        <object
                          data={experience.termsDocumentUrl}
                          type="application/pdf"
                          className="w-full h-96 rounded-lg border border-gray-200"
                          aria-label="Terms and conditions document"
                        >
                          <div className="p-4 text-sm text-gray-600">
                            Preview unavailable.{" "}
                            <a
                              href={experience.termsDocumentUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary hover:underline"
                            >
                              Open the document
                            </a>{" "}
                            instead.
                          </div>
                        </object>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </div>

          {/* Booking — a compact card on a laptop; on a phone a bar at the
              bottom with the price and one button, the tickets in a sheet. */}
          <div className="hidden lg:col-span-1 lg:block">
            <Card className="sticky top-4" ref={bookingCardRef} data-testid="booking-card">
              <CardContent className="p-5">{bookingPanel}</CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* Phone: price and one button at the bottom; the tickets open in a sheet. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-white/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] backdrop-blur lg:hidden" data-testid="booking-bar">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <div className="min-w-0 flex-1">
            {myBooking ? (
              <>
                <p className="text-sm font-bold text-emerald-800">You're going</p>
                <p className="truncate text-xs text-gray-600">{myStatus?.label}</p>
              </>
            ) : (
              <>
                {priceLine}
                {!eventHasPassed && isMvgForming && mvgSpotsNeeded > 0 && (
                  <p className="truncate text-xs text-violet-700">{mvgSpotsNeeded} more needed</p>
                )}
              </>
            )}
          </div>
          <div className="w-44 shrink-0 [&_button]:py-3">
            {ticketSkus.length > 0 && !myBooking && !eventHasPassed && !(spotsLeft <= 0 && (experience.maxParticipants || 0) > 0) && !userActiveReservation
              ? <Button className="w-full font-semibold" onClick={() => setBookingSheetOpen(true)} data-testid="button-choose-ticket-bar"><Ticket className="mr-2 h-4 w-4" /> Book</Button>
              : mainAction("bar")}
          </div>
        </div>
      </div>

      <Sheet open={bookingSheetOpen} onOpenChange={setBookingSheetOpen}>
        <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-2xl" data-testid="booking-sheet">
          <SheetHeader className="text-left">
            <SheetTitle>{experience.title}</SheetTitle>
            <SheetDescription>{formatEventWhen(experience as any)}</SheetDescription>
          </SheetHeader>
          <div className="mt-4 space-y-3">
            {ticketPicker}
            {ticketSkus.length === 0 && mainAction("sheet")}
            {depositBox}
          </div>
        </SheetContent>
      </Sheet>

      <Dialog open={ticketOpen} onOpenChange={setTicketOpen}>
        <DialogContent className="max-w-sm" data-testid="ticket-dialog">
          <DialogHeader>
            <DialogTitle>Your ticket</DialogTitle>
            <DialogDescription>{experience.title} · {formatEventWhen(experience as any)}</DialogDescription>
          </DialogHeader>
          {myStatus && <p className="text-sm font-semibold text-emerald-800">{myStatus.label}</p>}
          {myBooking && <TicketQr bookingId={myBooking.id} defaultRevealed />}
          {myBooking && (
            <Link href={`/my-bookings?booking=${myBooking.id}`} className="text-center text-sm text-primary hover:underline">
              See the booking details
            </Link>
          )}
        </DialogContent>
      </Dialog>

      {/* Share Kit Modal */}
      <ShareKitModal
        open={showShareModal}
        onClose={() => setShowShareModal(false)}
        experience={{
          id: experience.id,
          title: experience.title,
          location: experience.location ?? undefined,
          coverImageUrl: experience.coverImageUrl ?? undefined,
          lifecycleStatus: experience.lifecycleStatus ?? undefined,
          participantsNeeded: Math.max(0, (experience.minimumParticipants ?? 0) - liveParticipantCount),
          currency: experience.currency ?? undefined,
        }}
        brandKit={{
          squareUrl: creatorProfile?.brandKitSquareUrl,
          verticalUrl: creatorProfile?.brandKitVerticalUrl,
        }}
      />
      <EventSocialProofToast experienceId={experience.id} />
    </div>
  );
}
