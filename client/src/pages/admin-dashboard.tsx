import { eventTimeZone, formatInZone } from "@shared/eventTime";
import AdminEventFees from "@/components/AdminEventFees";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import AdminCreatorApprovals from "@/components/AdminCreatorApprovals";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import Navigation from "@/components/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { normalizeImageUrl, getVenueImage } from "@/lib/utils";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { isAutoApprovedVenue } from "@shared/venueAutoApproval";
import { 
  Shield, 
  Users, 
  Calendar, 
  Building,
  Settings,
  CheckCircle,
  XCircle,
  Clock,
  Eye,
  Trash2,
  UserCheck,
  UserX,
  Search,
  Layout,
  ChevronDown,
  ChevronUp,
  Image,
  DollarSign,
  Bed,
  UserCog,
  Target,
  ListOrdered,
  Archive,
  Handshake,
  Edit,
  FileText,
} from "lucide-react";
import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { isUnauthorizedError, isAdminUser } from "@/lib/authUtils";
import { formatMvgParticipantCount } from "@/lib/participantCounts";
import { AdminVenueCalendar } from "@/components/AdminVenueCalendar";
import type { Venue, Experience, ServiceProvider } from "@shared/schema";
import AdminTutorialVideos from "@/components/AdminTutorialVideos";
import AdminFailedPayouts from "@/components/AdminFailedPayouts";
import AdminDrafts from "@/components/AdminDrafts";
import AdminStarterIdeas from "@/components/AdminStarterIdeas";
import AdminPushNotifications from "@/components/AdminPushNotifications";
import AdminReports from "@/components/AdminReports";
import AdminProfiles from "@/components/AdminProfiles";
import AdminPaymentDifferences from "@/components/AdminPaymentDifferences";
import AdminPayoutOverview from "@/components/AdminPayoutOverview";
import { AdminSlotFeeDefaults, AdminVenueSlotFee } from "@/components/AdminSlotFees";
import { CityMenu } from "@/components/CityMenu";
import { useAdminCity } from "@/hooks/useAdminCity";
import { AdminCityHiddenNote } from "@/components/AdminCityHiddenNote";
import { AdminGrowthManagers } from "@/components/AdminGrowthManagers";
import { AdminUnfinishedSignups } from "@/components/AdminUnfinishedSignups";
import { LIVE_CITIES } from "@shared/cities";
import { getVenueDealLabel,
  dealCurrencySymbol as dealSymbol, formatVenueDealSummary, normalizeVenueDealModel } from "@shared/venueDealModels";
import { eventCategoryLabel } from "@shared/eventCategories";

interface VenueWithOwner extends Venue {
  ownerName: string | null;
  ownerEmail: string | null;
}
interface PaginatedExperiences {
  items: Experience[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  stats: { total: number; published: number; approved: number; pending: number };
}
interface PaginatedList<T> { items: T[]; pagination: { page:number; pageSize:number; total:number; totalPages:number }; stats?: Record<string, number>; /** Rows the city switch leaves out. */ hiddenByCity?: number }
interface AdminUserInventory {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  role: string | null;
  createdAt: string | null;
  city?: string | null;
  businessNames?: string[] | null;
  /** An account that only holds a page a growth manager made. */
  holdingPage?: "open" | "handed_over" | null;
  bookingCount: number;
  activeBookingCount: number;
  lastBookingAt: string | null;
  hasParticipantProfile: boolean;
  venueListingCount: number;
  venueDraftCount: number;
  venuePendingCount: number;
  venueApprovedCount: number;
  venueRejectedCount: number;
}

interface AdminDealLedgerItem {
  id: string;
  contractType: "venue" | "promotion" | "booking" | "payout";
  dealType: string;
  status: string;
  terms: Record<string, any>;
  currency: string;
  acceptedAt: string | null;
  experience: { id: string; title: string };
  creator: { id: string; name: string; email: string | null };
  counterparty: { id: string | null; name: string; email: string | null; role: string };
  negotiation?: {
    isCountered: boolean;
    pendingActionBy: string | null;
    originalTerms: Record<string, any>;
    currentTerms: Record<string, any>;
    declineReason: string | null;
    rounds: Array<{
      from: string;
      status: string;
      model: string;
      terms: Record<string, any>;
      note: string | null;
      at: string | null;
    }>;
  } | null;
}

// Renders the headline number of a terms object (%, fee, sponsorship) so the admin
// can see exactly what each side put on the table during a negotiation.
function summariseTerms(terms: Record<string, any> | undefined, currency: string): string {
  const t = terms || {};
  const parts: string[] = [];
  if (t.revenueSharePct !== undefined && t.revenueSharePct !== null) parts.push(`${Number(t.revenueSharePct)}% rev share`);
  if (t.commissionPct !== undefined && t.commissionPct !== null) parts.push(`${Number(t.commissionPct)}% commission`);
  if (Number(t.fixedFee || 0) > 0) parts.push(`${formatCurrency(t.fixedFee, currency)} fee`);
  if (Number(t.perHeadAmount || 0) > 0) parts.push(`${formatCurrency(t.perHeadAmount, currency)}/head`);
  if (Number(t.perRoomPerNight || 0) > 0) parts.push(`${formatCurrency(t.perRoomPerNight, currency)}/room/night`);
  if (Number(t.minimumSpend || 0) > 0) parts.push(`${formatCurrency(t.minimumSpend, currency)} min spend`);
  if (Number(t.accessFee || 0) > 0) parts.push(`${formatCurrency(t.accessFee, currency)} access`);
  if (Number(t.sponsorshipAmount || 0) > 0) parts.push(`${formatCurrency(t.sponsorshipAmount, currency)} sponsorship`);
  if (t.milestoneAttendeeTarget) parts.push(`${Number(t.milestoneAttendeeTarget)} bookings → ${Number(t.milestoneRewardTickets || 0)} ticket(s)`);
  return parts.join(" · ") || "—";
}

// Helper to format currency with proper symbol
// DATA CONTRACT: Currency must come from experience.currency - never default to USD
function formatCurrency(amount: number | string | null | undefined, currency?: string): string {
  if (amount === null || amount === undefined) return 'N/A';
  const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(numAmount)) return 'N/A';
  if (!currency) {
    console.warn('[DataContract] Currency missing - using experience.currency is required');
  }
  const currencyCode = (currency || 'EUR').toUpperCase(); // Default EUR for existing data migration
  const symbols: Record<string, string> = {
    USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'C$', AUD: 'A$', CHF: 'CHF '
  };
  const symbol = symbols[currencyCode] || currencyCode + ' ';
  return `${symbol}${numAmount.toFixed(2)}`;
}

function formatDealType(value: unknown): string {
  const normalized = typeof value === "string" && value.trim() ? value : "unknown";
  // A venue's fixed fee is charged per ticket sold (66.10c, 66.3).
  if (normalized === "fixed_fee") return "Per ticket";
  return normalized.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDealTerms(deal: AdminDealLedgerItem): string {
  const terms = deal.terms || {};

  // Every venue agreement — contract, bid or emailed invite — is described by
  // the shared vocabulary, so a deal saved under an older key still reads
  // correctly and no model is left to fall through to "Terms recorded".
  if (deal.contractType === "venue" && normalizeVenueDealModel(deal.dealType)) {
    return formatVenueDealSummary(deal.dealType, terms, deal.currency);
  }

  switch (deal.dealType) {
    case "commission_per_ticket":
      return `${Number(terms.commissionPct || 0)}% commission per ticket`;
    case "milestone_barter":
      return `${Number(terms.milestoneAttendeeTarget || 0)} bookings for ${Number(terms.milestoneRewardTickets || 0)} ticket(s)`;
    case "brand_barter":
      return terms.brandPitch || "Brand barter";
    case "financial_sponsorship":
      return formatCurrency(terms.sponsorshipAmount || 0, deal.currency);
    case "revenue_share":
      return `${Number(terms.revenueSharePct || 0)}% revenue share`;
    case "fixed_fee":
    case "upfront_rental":
    case "venue_sponsored":
      return formatCurrency(terms.fixedFee || 0, deal.currency);
    case "per_head":
      return `${formatCurrency(terms.perHeadAmount || 0, deal.currency)} per attendee`;
    case "minimum_spend":
      return `${formatCurrency(terms.minimumSpend || 0, deal.currency)} minimum spend`;
    case "access_only":
      return Number(terms.accessFee || 0) > 0
        ? `${formatCurrency(terms.accessFee, deal.currency)} access fee`
        : "Access only";
    case "ticket_booking":
      return (terms.isDepositOnly
        ? `${formatCurrency(terms.amount, deal.currency)} deposit · ${formatCurrency(terms.totalPrice, deal.currency)} total`
        : `${formatCurrency(terms.amount, deal.currency)} booking payment`)
        // Venue slots (122.1): Great's fee in money, and a cancellation the venue is still paid for.
        + (terms.platformFee !== undefined ? ` · Great's fee ${formatCurrency(terms.platformFee, deal.currency)}` : "")
        + (terms.keptOnCancel ? " · cancelled, no refund: venue still paid" : "");
    case "scheduled_payout":
      return `${formatCurrency(Number(terms.totalGross || 0) + Number(terms.additionalGross || 0), deal.currency)} gross · ${formatCurrency(terms.platformFee || 0, deal.currency)} platform fee`
        + (terms.organiserShare !== undefined && !(Number(terms.organiserShare) === 0 && Number(terms.venueShare) > 0)
          ? ` · organiser ${formatCurrency(terms.organiserShare, deal.currency)}` : "")
        + (Number(terms.venueShare) > 0 ? ` · venue ${formatCurrency(terms.venueShare, deal.currency)}` : "");
    default:
      return "Terms recorded";
  }
}

function ledgerTypeLabel(contractType: AdminDealLedgerItem["contractType"]): string {
  if (contractType === "venue") return "Venue Agreement";
  if (contractType === "promotion") return "Promotion Agreement";
  if (contractType === "booking") return "Booking Transaction";
  return "Platform Payout";
}

function LedgerStatusBadge({ status }: { status: string }) {
  const normalized = status || "pending";
  // 66.28b: paid out, but a share is held for someone without Stripe.
  if (normalized === "partly_paid") {
    return <Badge className="whitespace-nowrap bg-amber-100 text-amber-800"><Clock className="mr-1 h-3 w-3" />Partly paid, share held</Badge>;
  }
  // 66.10a/b: an offer on an event that will not take place.
  if (normalized === "withdrawn") {
    return <Badge className="whitespace-nowrap bg-gray-100 text-gray-700"><XCircle className="mr-1 h-3 w-3" />Withdrawn (event cancelled)</Badge>;
  }
  if (["accepted", "confirmed", "fully_paid", "deposit_paid", "completed", "paid"].includes(normalized)) {
    return <Badge className="whitespace-nowrap bg-green-100 text-green-800"><CheckCircle className="mr-1 h-3 w-3" />{formatDealType(normalized)}</Badge>;
  }
  if (["declined", "cancelled", "refunded", "failed", "voided"].includes(normalized)) {
    return <Badge className="whitespace-nowrap bg-red-100 text-red-800"><XCircle className="mr-1 h-3 w-3" />{formatDealType(normalized)}</Badge>;
  }
  return <Badge className="whitespace-nowrap bg-amber-100 text-amber-800"><Clock className="mr-1 h-3 w-3" />{formatDealType(normalized)}</Badge>;
}

export default function AdminDashboard() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const adminCity = useAdminCity();
  const [activeTab, setActiveTab] = useState("experiences");
  const [reviewNotes, setReviewNotes] = useState("");
  const [, setLocation] = useLocation();
  const [expandedExperiences, setExpandedExperiences] = useState<Set<string>>(new Set());
  const [experienceStatusFilter, setExperienceStatusFilter] = useState<string>("all");
  const [selectedDeal, setSelectedDeal] = useState<AdminDealLedgerItem | null>(null);
  const [experiencePage, setExperiencePage] = useState(1);
  const [applicationPage, setApplicationPage] = useState(1);
  const [venuePage, setVenuePage] = useState(1);
  const [servicePage, setServicePage] = useState(1);
  const [userPage, setUserPage] = useState(1);
  const [userRoleFilter, setUserRoleFilter] = useState("all");
  const [venueStatusFilter, setVenueStatusFilter] = useState<string>("all");
  const experiencePageSize = 10;

  const openVenueOverview = (ownerSearch = "") => {
    setSearchTerm(ownerSearch);
    setVenueStatusFilter("all");
    setVenuePage(1);
    setActiveTab("venues");
    window.requestAnimationFrame(() => {
      document.getElementById("admin-dashboard-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const toggleExperienceDetails = (id: string) => {
    setExpandedExperiences(prev => {
      const newSet = new Set(prev);
      if (newSet.has(id)) {
        newSet.delete(id);
      } else {
        newSet.add(id);
      }
      return newSet;
    });
  };

  // Redirect to login if not authenticated or not admin
  useEffect(() => {
    if (!isLoading && (!isAuthenticated || !isAdminUser(user))) {
      toast({
        title: "Unauthorized",
        description: "You don't have admin access.",
        variant: "destructive",
      });
      setTimeout(() => {
        setLocation("/");
      }, 500);
      return;
    }
  }, [isAuthenticated, isLoading, user, toast]);

  // All experiences query (for full visibility)
  const { data: experienceResponse, isLoading: experiencesLoading } = useQuery<PaginatedExperiences>({
    queryKey: ["/api/admin/experiences", experiencePage, experienceStatusFilter, searchTerm, adminCity.param],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(experiencePage), pageSize: String(experiencePageSize), status: experienceStatusFilter });
      if (searchTerm.trim()) params.set("search", searchTerm.trim());
      if (adminCity.param) params.set("city", adminCity.param);
      const response = await apiRequest("GET", `/api/admin/experiences?${params}`);
      return response.json();
    },
    enabled: isAuthenticated && isAdminUser(user),
    retry: false,
  });
  const allExperiences = experienceResponse?.items ?? [];
  const experiencePagination = experienceResponse?.pagination;
  const experienceStats = experienceResponse?.stats;

  useEffect(() => { setExperiencePage(1); }, [experienceStatusFilter, searchTerm, adminCity.param]);

  // Community applications query
  const { data: applicationResponse, isLoading: applicationsLoading } = useQuery<PaginatedList<any>>({
    queryKey: ["/api/admin/community-applications", applicationPage, searchTerm],
    queryFn: async () => (await apiRequest("GET", `/api/admin/community-applications?page=${applicationPage}&pageSize=10&search=${encodeURIComponent(searchTerm)}`)).json(),
    enabled: false,
    retry: false,
  });
  const communityApplications = applicationResponse?.items ?? [];

  const { data: userResponse, isLoading: usersLoading } = useQuery<PaginatedList<AdminUserInventory>>({
    queryKey: ["/api/admin/users", userPage, userRoleFilter, searchTerm, adminCity.param],
    queryFn: async () => (await apiRequest("GET", adminCity.withCity(`/api/admin/users?page=${userPage}&pageSize=10&role=${userRoleFilter}&search=${encodeURIComponent(searchTerm)}`))).json(),
    enabled: isAuthenticated && isAdminUser(user),
    retry: false,
  });
  const registeredUsers = userResponse?.items ?? [];

  // All venues query (not just pending)
  const { data: venueResponse, isLoading: venuesLoading } = useQuery<PaginatedList<VenueWithOwner> | VenueWithOwner[]>({
    queryKey: ["/api/admin/venues", venuePage, venueStatusFilter, searchTerm, adminCity.param],
    queryFn: async () => (await apiRequest("GET", adminCity.withCity(`/api/admin/venues?page=${venuePage}&pageSize=10&status=${venueStatusFilter}&search=${encodeURIComponent(searchTerm)}`))).json(),
    enabled: isAuthenticated && isAdminUser(user),
    retry: false,
  });
  const allVenues = Array.isArray(venueResponse)
    ? venueResponse
    : Array.isArray(venueResponse?.items) ? venueResponse.items : [];
  const venueStats = Array.isArray(venueResponse)
    ? {
        total: venueResponse.length,
        approved: venueResponse.filter((venue) => venue.status === "approved").length,
        pending: venueResponse.filter((venue) => venue.status === "pending").length,
        draft: venueResponse.filter((venue) => venue.status === "draft").length,
        rejected: venueResponse.filter((venue) => venue.status === "rejected").length,
      }
    : venueResponse?.stats;
  const venuePagination = Array.isArray(venueResponse) ? undefined : venueResponse?.pagination;

  // Pending services query
  const { data: serviceResponse, isLoading: servicesLoading} = useQuery<PaginatedList<ServiceProvider>>({
    queryKey: ["/api/admin/services", servicePage, searchTerm],
    queryFn: async () => (await apiRequest("GET", `/api/admin/services?page=${servicePage}&pageSize=10&search=${encodeURIComponent(searchTerm)}`)).json(),
    enabled: false,
    retry: false,
  });
  const pendingServices = serviceResponse?.items ?? [];
  useEffect(() => { setApplicationPage(1); setVenuePage(1); setServicePage(1); setUserPage(1); }, [searchTerm, adminCity.param]);
  useEffect(() => { setVenuePage(1); }, [venueStatusFilter]);
  useEffect(() => { setUserPage(1); }, [userRoleFilter]);

  // Platform stats query
  const { data: stats = {}, isLoading: statsLoading } = useQuery({
    queryKey: ["/api/admin/stats"],
    enabled: isAuthenticated && isAdminUser(user),
    retry: false,
  });

  const { data: dealLedger = [], isLoading: dealLedgerLoading } = useQuery<AdminDealLedgerItem[]>({
    queryKey: ["/api/admin/deal-ledger", adminCity.query],
    enabled: isAuthenticated && isAdminUser(user),
    retry: false,
  });

  // Approve/Reject Experience
  const updateExperienceStatus = useMutation({
    mutationFn: async ({ id, status, notes }: { id: string; status: string; notes?: string }) => {
      const response = await apiRequest("PATCH", `/api/admin/experiences/${id}`, { status, reviewNotes: notes });
      return response.json();
    },
    onSuccess: async (data, variables) => {
      // Comprehensive cache invalidation for experience status change
      const invalidationPromises = [
        // All experiences lists (use new endpoint)
        queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/experiences"] }),
        
        // Experience-specific queries
        queryClient.invalidateQueries({ queryKey: ['event', variables.id] }),
        queryClient.invalidateQueries({ queryKey: ['experience', variables.id] }),
        
        // Experience-related data
        queryClient.invalidateQueries({ queryKey: ['rooms', variables.id] }),
        queryClient.invalidateQueries({ queryKey: ['pricing', variables.id] }),
        
        // Creator's experiences list
        queryClient.invalidateQueries({ queryKey: ['/api/my-experiences'] }),
      ];
      
      await Promise.all(invalidationPromises);
      
      setReviewNotes("");
      toast({
        title: data.publicationBlocked ? "MVG Deadline Expired" : "Experience Updated",
        description: data.message || "Experience status has been updated successfully.",
        variant: data.publicationBlocked ? "destructive" : "default",
      });
    },
    onError: (error) => {
      toast({
        title: "Update Failed",
        description: "Failed to update experience status.",
        variant: "destructive",
      });
    },
  });

  // Calls the event off and refunds every buyer; archiving only hides it.
  const cancelAndRefund = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const response = await apiRequest("POST", `/api/admin/experiences/${id}/cancel-and-refund`, { reason });
      return response.json();
    },
    onSuccess: async (result: any) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/payout-overview"] }),
      ]);
      toast({ title: "Event cancelled", description: result?.message });
    },
    onError: (error: Error) => toast({ title: "Not cancelled", description: error.message, variant: "destructive" }),
  });

  const archiveExperience = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiRequest("PATCH", `/api/admin/experiences/${id}/archive`, {});
      return response.json();
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/experiences"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/creator/experiences"] }),
      ]);
      toast({
        title: "Experience Archived",
        description: "It is removed from active listings and retained for financial audit.",
      });
    },
    onError: () => toast({
      title: "Archive Failed",
      description: "The experience could not be archived.",
      variant: "destructive",
    }),
  });

  /**
   * Allow (or withdraw) the untracked "Manual agreement" deal on one event.
   *
   * It settles off-platform — the app records a percentage it can never see,
   * verify or collect — so it is granted case by case on request, rather than
   * sitting in the organiser's deal dropdown where it became the easy default.
   */
  const setManualDealUnlock = useMutation({
    mutationFn: async ({ id, unlocked }: { id: string; unlocked: boolean }) => {
      const response = await apiRequest("PATCH", `/api/admin/experiences/${id}/manual-deal`, { unlocked });
      return response.json();
    },
    onSuccess: async (_data, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/experiences"] }),
      ]);
      toast({
        title: variables.unlocked ? "Manual agreement enabled" : "Manual agreement disabled",
        description: variables.unlocked
          ? "The organiser can now select the untracked deal on this event only."
          : "The organiser can no longer select it. Any deal already agreed is untouched.",
      });
    },
    onError: () => toast({
      title: "Could not change manual deal availability",
      description: "Please try again.",
      variant: "destructive",
    }),
  });

  // Approve/Reject Community Application
  const updateApplicationStatus = useMutation({
    mutationFn: async ({ id, status, notes }: { id: string; status: string; notes?: string }) => {
      return await apiRequest("PATCH", `/api/admin/community-applications/${id}`, { status, reviewNotes: notes });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/community-applications"] });
      setReviewNotes("");
      toast({
        title: "Application Updated",
        description: "Community application has been reviewed successfully.",
      });
    },
    onError: (error) => {
      toast({
        title: "Update Failed",
        description: "Failed to update application status.",
        variant: "destructive",
      });
    },
  });

  const updateUserRole = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: string }) => {
      return apiRequest("POST", `/api/admin/users/${id}/assign-role`, { role });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "User Updated", description: "The account role has been updated." });
    },
    onError: () => {
      toast({
        title: "Role Update Failed",
        description: "The account role could not be updated.",
        variant: "destructive",
      });
    },
  });

  // Approve/Reject Venue
  const updateVenueStatus = useMutation({
    mutationFn: async ({ id, status, notes, slug }: { id: string; status: string; notes?: string; slug?: string }) => {
      return await apiRequest("PATCH", `/api/admin/venues/${id}`, { status, reviewNotes: notes });
    },
    onSuccess: async (_data, variables) => {
      // Comprehensive cache invalidation for venue status change
      const invalidationPromises = [
        // All venues lists
        queryClient.invalidateQueries({ queryKey: ["/api/admin/venues"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/venues"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/user/venues"] }),
        
        // Venue-specific queries
        queryClient.invalidateQueries({ queryKey: ['venue', variables.id] }),
        queryClient.invalidateQueries({ queryKey: ['venue', variables.slug] }),
      ];
      
      // Invalidate public venue page by slug (status change affects visibility)
      if (variables.slug) {
        invalidationPromises.push(
          queryClient.invalidateQueries({ queryKey: [`/api/v/${variables.slug}`] })
        );
      }
      
      await Promise.all(invalidationPromises);
      
      setReviewNotes("");
      toast({
        title: "Venue Updated",
        description: "Venue status has been updated successfully.",
      });
    },
    onError: (error) => {
      toast({
        title: "Update Failed",
        description: readableError(error, "Failed to update venue status."),
        variant: "destructive",
      });
    },
  });

  // Delete Venue
  const deleteVenue = useMutation({
    mutationFn: async ({ id, slug }: { id: string; slug?: string }) => {
      const response = await apiRequest("DELETE", `/api/admin/venues/${id}`);
      return await response.json().catch(() => ({}));
    },
    onSuccess: async (_data, variables) => {
      // Comprehensive cache invalidation for venue deletion
      const invalidationPromises = [
        // All venues lists
        queryClient.invalidateQueries({ queryKey: ["/api/admin/venues"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/venues"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/user/venues"] }),
        
        // Venue-specific queries
        queryClient.invalidateQueries({ queryKey: ['venue', variables.id] }),
        queryClient.invalidateQueries({ queryKey: ['venue', variables.slug] }),
      ];
      
      // Invalidate public venue page
      if (variables.slug) {
        invalidationPromises.push(
          queryClient.invalidateQueries({ queryKey: [`/api/v/${variables.slug}`] })
        );
      }
      
      await Promise.all(invalidationPromises);
      
      toast({
        title: (_data as any)?.outcome === "archived" ? "Venue removed" : "Venue deleted",
        description: (_data as any)?.message || "The venue is deleted.",
      });
    },
    onError: (error) => {
      toast({
        title: "Delete Failed",
        description: readableError(error, "Failed to delete venue."),
        variant: "destructive",
      });
    },
  });

  // Update Venue Display Preferences
  const updateVenueDisplayPrefs = useMutation({
    mutationFn: async ({ id, servicesPlacement, slug }: { id: string; servicesPlacement: "sidebar" | "inline"; slug?: string }) => {
      return await apiRequest("PATCH", `/api/admin/venues/${id}/display-prefs`, { 
        displayPrefs: { servicesPlacement } 
      });
    },
    onSuccess: async (_data, variables) => {
      // Invalidate all venue-related queries for immediate UI update
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/venues"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/venues"] });
      
      // Invalidate individual venue query by slug for public page cache
      if (variables.slug) {
        await queryClient.invalidateQueries({ queryKey: [`/api/v/${variables.slug}`] });
      }
      
      toast({
        title: "Display Settings Updated",
        description: "Venue display preferences have been updated.",
      });
    },
    onError: (error) => {
      toast({
        title: "Update Failed",
        description: "Failed to update display preferences.",
        variant: "destructive",
      });
    },
  });

  // Approve/Reject Service
  const updateServiceStatus = useMutation({
    mutationFn: async ({ id, status, notes }: { id: string; status: string; notes?: string }) => {
      return await apiRequest("PATCH", `/api/admin/services/${id}`, { status, reviewNotes: notes });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/services"] });
      setReviewNotes("");
      toast({
        title: "Service Updated",
        description: "Service status has been updated successfully.",
      });
    },
    onError: (error) => {
      toast({
        title: "Update Failed",
        description: "Failed to update service status.",
        variant: "destructive",
      });
    },
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "published":
        return <Badge className="bg-green-100 text-green-800" data-testid="badge-published"><CheckCircle className="w-3 h-3 mr-1" />Published</Badge>;
      case "approved":
        return <Badge className="bg-green-100 text-green-800" data-testid="badge-approved"><CheckCircle className="w-3 h-3 mr-1" />Approved</Badge>;
      case "pending":
      case "pending_approval":
        return <Badge className="bg-yellow-100 text-yellow-800" data-testid="badge-pending"><Clock className="w-3 h-3 mr-1" />Pending Review</Badge>;
      case "rejected":
        return <Badge className="bg-red-100 text-red-800" data-testid="badge-rejected"><XCircle className="w-3 h-3 mr-1" />Rejected</Badge>;
      case "draft":
        return <Badge className="bg-gray-100 text-gray-800" data-testid="badge-draft"><Clock className="w-3 h-3 mr-1" />Draft</Badge>;
      case "cancelled":
      case "archived":
        return <Badge className="bg-gray-100 text-gray-700" data-testid="badge-archived"><Archive className="w-3 h-3 mr-1" />Archived</Badge>;
      default:
        return <Badge variant="secondary">{status}</Badge>;
    }
  };

  if (isLoading || !isAuthenticated || !isAdminUser(user)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navigation />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3 mb-2">
                <Shield className="w-8 h-8 text-red-500" />
                <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Admin Dashboard</h1>
              </div>
              <p className="text-gray-600 dark:text-gray-400">Manage platform operations, users, agreements, and transactions</p>
            </div>
            {/* City switch (66.24, board C2): every tab shows only this city. */}
            <div className="flex items-center gap-2" data-testid="admin-city-switch">
              <span className="text-sm font-medium text-gray-500">City</span>
              <CityMenu />
            </div>
          </div>
          {adminCity.param ? (
            <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="admin-city-note">
              You are looking at {adminCity.param} only. Switch to All cities to see everything.
            </p>
          ) : (
            <p className="mt-4 rounded-xl bg-gray-100 px-4 py-3 text-sm text-gray-700 dark:bg-gray-800 dark:text-gray-300" data-testid="admin-city-note">
              You are looking at all cities.
            </p>
          )}
        </div>

        {/* Stats Cards */}
        <div className="mb-8 grid grid-cols-1 gap-6 md:grid-cols-3">
          <Card data-testid="card-experience-stats">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Experiences</p>
                  <p className="text-2xl font-bold" data-testid="text-experience-total">{experienceStats?.total ?? 0}</p>
                  <div className="mt-2 text-xs text-muted-foreground">
                    <span className="text-blue-600 dark:text-blue-400" data-testid="text-experience-published">
                      {experienceStats?.published ?? 0} published
                    </span>
                    {" • "}
                    <span className="text-green-600 dark:text-green-400" data-testid="text-experience-approved">
                      {experienceStats?.approved ?? 0} approved
                    </span>
                    {" • "}
                    <span className="text-yellow-600 dark:text-yellow-400" data-testid="text-experience-pending">
                      {experienceStats?.pending ?? 0} pending
                    </span>
                  </div>
                </div>
                <Calendar className="w-8 h-8 text-blue-500" />
              </div>
            </CardContent>
          </Card>

          <Card data-testid="card-user-stats">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Registered Users</p>
                  <p className="text-2xl font-bold" data-testid="text-user-total">{userResponse?.stats?.total ?? 0}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {userResponse?.stats?.participant ?? 0} participants
                  </p>
                </div>
                <Users className="h-8 w-8 text-emerald-500" />
              </div>
            </CardContent>
          </Card>

          <Card data-testid="card-venue-stats">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Venue profiles</p>
                  <p className="text-2xl font-bold" data-testid="text-venue-total">{venueStats?.total ?? 0}</p>
                   <div className="mt-2 text-xs text-muted-foreground">
                    <span className="text-green-600 dark:text-green-400" data-testid="text-venue-approved">
                      {venueStats?.approved ?? 0} approved
                    </span>
                    {" • "}
                    <span className="text-yellow-600 dark:text-yellow-400" data-testid="text-venue-pending">
                      {venueStats?.pending ?? 0} pending
                    </span>
                    {" • "}
                    <span className="text-slate-600 dark:text-slate-300" data-testid="text-venue-draft">
                      {venueStats?.draft ?? 0} draft
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="link"
                    className="mt-2 h-auto p-0 text-xs"
                    onClick={() => openVenueOverview()}
                    data-testid="button-open-venue-overview"
                  >
                    Open venue overview
                  </Button>
                </div>
                <Building className="w-8 h-8 text-purple-500" />
              </div>
            </CardContent>
          </Card>

        </div>

        {/* Quick Actions */}
        <div className="mb-6 flex gap-4">
          <Button variant="outline" onClick={() => setLocation('/admin/promoters')}>
            <Target className="h-4 w-4 mr-2" />
            Manage Affiliates
          </Button>
        </div>

        {/* Search Bar */}
        <div className="mb-6">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
            <Input
              placeholder="Search across all content..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10"
            />
          </div>
        </div>

        <Tabs id="admin-dashboard-tabs" value={activeTab} onValueChange={setActiveTab} className="scroll-mt-4 space-y-6">
          <TabsList className="flex h-auto flex-wrap">
            <TabsTrigger value="experiences">Experiences</TabsTrigger>
            <TabsTrigger value="deal-ledger">Deal Ledger</TabsTrigger>
            <TabsTrigger value="users">Users / Participants</TabsTrigger>
            <TabsTrigger value="creator-approvals">Creator Approvals</TabsTrigger>
            <TabsTrigger value="venues">Venues</TabsTrigger>
            <TabsTrigger value="profiles" data-testid="tab-admin-profiles">Communities</TabsTrigger>
            <TabsTrigger value="growth" data-testid="tab-admin-growth">Growth managers</TabsTrigger>
            <TabsTrigger value="drafts" data-testid="tab-admin-drafts">Drafts</TabsTrigger>
            <TabsTrigger value="starter-ideas" data-testid="tab-admin-starter-ideas">Starter ideas</TabsTrigger>
            <TabsTrigger value="payments" data-testid="tab-admin-payments">Payments</TabsTrigger>
            <TabsTrigger value="venue-offers">Venue Offers</TabsTrigger>
            <TabsTrigger value="venue-calendars">Venue Calendars</TabsTrigger>
            <TabsTrigger value="content">Content</TabsTrigger>
            <TabsTrigger value="notifications" data-testid="tab-admin-notifications">Notifications</TabsTrigger>
            <TabsTrigger value="reports" data-testid="tab-admin-reports">Reports</TabsTrigger>
          </TabsList>

          <TabsContent value="growth" className="space-y-6">
            <AdminGrowthManagers />
          </TabsContent>

          <TabsContent value="reports" className="space-y-6">
            <AdminReports />
          </TabsContent>

          <TabsContent value="notifications" className="space-y-6">
            <AdminPushNotifications />
          </TabsContent>

          <TabsContent value="experiences" className="space-y-6">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-semibold">Experience Management</h2>
              <div className="flex items-center gap-2">
                <Label htmlFor="experience-filter" className="text-sm">Filter:</Label>
                <select
                  id="experience-filter"
                  value={experienceStatusFilter}
                  onChange={(e) => setExperienceStatusFilter(e.target.value)}
                  className="border rounded-md px-3 py-1 text-sm bg-white dark:bg-gray-800"
                  data-testid="select-experience-filter"
                >
                  <option value="all">All Experiences</option>
                  <option value="pending">Pending Review</option>
                  <option value="approved">Approved</option>
                  <option value="published">Published</option>
                  <option value="rejected">Rejected</option>
                  <option value="draft">Drafts</option>
                  <option value="cancelled">Archived</option>
                </select>
              </div>
            </div>

            {experiencesLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
              </div>
            ) : (() => {
              const filteredExperiences = allExperiences;

              return filteredExperiences.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <Calendar className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No experiences found</h3>
                  <p className="text-gray-600 dark:text-gray-400">
                    {experienceStatusFilter === "pending" 
                      ? "All experiences have been reviewed" 
                      : `No ${experienceStatusFilter} experiences match your search`}
                  </p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {filteredExperiences.map((experience: any) => (
                  <Card key={experience.id} data-testid={`card-experience-${experience.id}`}>
                    <CardContent className="p-4 sm:p-6">
                      {/* On phones (and in the iOS/Android app) the card stacks:
                          cover, details, then the action buttons wrapping onto
                          as many rows as they need. A single row used to push
                          the fee, cancel and archive buttons off the screen. */}
                      <div className="flex flex-col gap-4 mb-4 lg:flex-row">
                        {/* Cover Image */}
                        <div className="w-32 h-24 flex-shrink-0 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800">
                          {experience.coverImageUrl ? (
                            <img 
                              src={normalizeImageUrl(experience.coverImageUrl) || ''} 
                              alt={experience.title} 
                              className="w-full h-full object-cover"
                              data-testid={`img-experience-cover-${experience.id}`}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-gray-400">
                              <Calendar className="w-8 h-8" />
                            </div>
                          )}
                        </div>
                        
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
                            <h3 className="font-semibold text-lg min-w-0 [overflow-wrap:anywhere]">{experience.title}</h3>
                            {getStatusBadge(experience.status)}
                          </div>
                          <p className="text-gray-600 dark:text-gray-400 mb-3 line-clamp-2 [overflow-wrap:anywhere]">{experience.description}</p>
                          {experience.cancellationReason && (
                            <p className="text-sm text-red-700 dark:text-red-300 mb-3" data-testid={`cancellation-reason-${experience.id}`}>
                              {experience.cancellationReason}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-gray-500 mb-3">
                            <span>Creator: {experience.creatorName}</span>
                            <span>Price: {(() => {
                              const skus = (experience as any).ticketSkus || [];
                              if (skus.length > 0) {
                                const prices = skus.map((s: any) => parseFloat(s.pricePerPerson || 0)).filter((p: number) => p > 0);
                                if (prices.length > 0) {
                                  const minPrice = Math.min(...prices);
                                  const hasMultiple = prices.length > 1 && new Set(prices).size > 1;
                                  return hasMultiple 
                                    ? `From ${formatCurrency(minPrice, (experience as any).currency)}`
                                    : formatCurrency(minPrice, (experience as any).currency);
                                }
                              }
                              return formatCurrency(experience.price, (experience as any).currency);
                            })()}</span>
                            <span className="[overflow-wrap:anywhere]">Category: {eventCategoryLabel(experience as any) || experience.category}</span>
                            <span className="[overflow-wrap:anywhere]">Location: {experience.location}</span>
                            <AdminEventCity experienceId={experience.id} city={(experience as any).city ?? null} />
                            <AdminHideFromPublic experienceId={experience.id} hidden={(experience as any).hiddenFromPublic === true} />
                            {experience.minimumParticipants && experience.minimumParticipants > 0 && (
                              <>
                                <span data-testid={`mvg-progress-text-${experience.id}`}>
                                  MVG: {formatMvgParticipantCount(
                                    experience.currentParticipants || 0,
                                    experience.minimumParticipants,
                                    (experience as any).lifecycleStatus === "confirmed"
                                      || (experience.currentParticipants || 0) >= experience.minimumParticipants,
                                  )}
                                </span>
                                {(experience as any).lifecycleStatus === 'confirmed' ? (
                                  <Badge className="bg-green-100 text-green-800" data-testid={`mvg-reached-badge-${experience.id}`}>
                                    ✅ MVG Reached
                                  </Badge>
                                ) : (experience as any).lifecycleStatus === 'cancelled' ? (
                                  <Badge className="bg-red-100 text-red-800" data-testid={`mvg-reached-badge-${experience.id}`}>
                                    ✗ Trip Cancelled
                                  </Badge>
                                ) : (
                                  <Badge className="bg-yellow-100 text-yellow-800" data-testid={`mvg-reached-badge-${experience.id}`}>
                                    ⏳ Pending MVG
                                  </Badge>
                                )}
                              </>
                            )}
                          </div>
                          {experience.reviewNotes && (
                            <div className="bg-gray-50 dark:bg-gray-800 p-3 rounded-lg">
                              <p className="text-sm"><strong>Review Notes:</strong> {experience.reviewNotes}</p>
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2 lg:ml-4 lg:flex-nowrap lg:items-start" data-testid={`actions-experience-${experience.id}`}>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setLocation(`/experience/${experience.id}`)}
                          >
                            <Eye className="w-4 h-4 mr-1" />
                            View
                          </Button>
                          {/* Moderation is not read-only: an admin who can see a
                              live listing has to be able to correct it. */}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setLocation(`/event-builder?edit=${experience.id}`)}
                            data-testid={`button-edit-experience-${experience.id}`}
                          >
                            <Edit className="w-4 h-4 mr-1" />
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant={experience.manualDealUnlocked ? "default" : "outline"}
                            title={experience.manualDealUnlocked
                              ? "Stop this event offering the untracked manual agreement"
                              : "Let this event offer the untracked manual agreement"}
                            onClick={() => {
                              const turningOn = !experience.manualDealUnlocked;
                              const question = turningOn
                                ? `Allow "${experience.title}" to use the untracked manual agreement? The app cannot see, verify or collect this money.`
                                : `Stop "${experience.title}" offering the untracked manual agreement? Any deal already agreed stays as it is.`;
                              if (window.confirm(question)) {
                                setManualDealUnlock.mutate({ id: experience.id, unlocked: turningOn });
                              }
                            }}
                            disabled={setManualDealUnlock.isPending}
                            data-testid={`button-manual-deal-${experience.id}`}
                          >
                            {experience.manualDealUnlocked ? "Manual deal: on" : "Manual deal: off"}
                          </Button>
                          <AdminEventFees event={experience} />
                          {experience.status !== "cancelled" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-700"
                              title="Cancel the event and refund every buyer"
                              onClick={() => {
                                const reason = window.prompt(`Cancel "${experience.title}" and refund every buyer? They are emailed. Give a reason:`);
                                if (reason !== null) cancelAndRefund.mutate({ id: experience.id, reason });
                              }}
                              disabled={cancelAndRefund.isPending}
                              data-testid={`button-cancel-refund-${experience.id}`}
                            >
                              Cancel &amp; refund
                            </Button>
                          )}
                          {experience.status !== "cancelled" && (
                            <Button
                              size="sm"
                              variant="outline"
                              title="Archive experience"
                              onClick={() => {
                                if (window.confirm(`Archive "${experience.title}"? It will be removed from public listings.`)) {
                                  archiveExperience.mutate(experience.id);
                                }
                              }}
                              disabled={archiveExperience.isPending}
                              data-testid={`button-archive-experience-${experience.id}`}
                            >
                              <Archive className="h-4 w-4" />
                              <span className="sr-only">Archive</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Show/Hide Details Toggle */}
                      <div className="border-t pt-3 mt-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => toggleExperienceDetails(experience.id)}
                          className="w-full flex items-center justify-center gap-2 text-sm"
                          data-testid={`button-toggle-details-${experience.id}`}
                        >
                          {expandedExperiences.has(experience.id) ? (
                            <>
                              <ChevronUp className="w-4 h-4" />
                              Hide Details
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-4 h-4" />
                              Show Details
                            </>
                          )}
                        </Button>
                      </div>

                      {/* Expanded Details Section */}
                      {expandedExperiences.has(experience.id) && (
                        <div className="border-t pt-4 mt-2 space-y-4" data-testid={`details-section-${experience.id}`}>
                          
                          {/* MVG Details - Prominently Displayed */}
                          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4" data-testid={`mvg-details-${experience.id}`}>
                            <div className="flex items-center gap-2 mb-3">
                              <Target className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                              <h4 className="font-semibold text-blue-900 dark:text-blue-100">MVG Details</h4>
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Min. Participants</span>
                                <span className="font-medium" data-testid={`mvg-min-participants-${experience.id}`}>
                                  {experience.minimumParticipants || 'Not set'}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Current</span>
                                <span className="font-medium" data-testid={`mvg-current-participants-${experience.id}`}>
                                  {experience.currentParticipants || 0}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Lifecycle</span>
                                <span className="font-medium" data-testid={`mvg-status-${experience.id}`}>
                                  {(() => {
                                    const ls = (experience as any).lifecycleStatus ?? 'confirmed';
                                    if (ls === 'confirmed') return <Badge className="bg-green-100 text-green-800 text-xs">Confirmed</Badge>;
                                    if (ls === 'cancelled') return <Badge className="bg-red-100 text-red-800 text-xs">Cancelled</Badge>;
                                    if (ls === 'forming') return <Badge className="bg-amber-100 text-amber-800 text-xs">Forming</Badge>;
                                    return <Badge variant="secondary" className="text-xs">{ls}</Badge>;
                                  })()}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">MVG Deadline</span>
                                <span className="font-medium" data-testid={`mvg-deadline-${experience.id}`}>
                                  {(experience as any).mvgDeadline ? formatInZone((experience as any).mvgDeadline, eventTimeZone(experience as any)) : 'Not set'}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Pricing Details */}
                          <div className="border rounded-lg p-4" data-testid={`pricing-details-${experience.id}`}>
                            <div className="flex items-center gap-2 mb-3">
                              <DollarSign className="w-5 h-5 text-green-600 dark:text-green-400" />
                              <h4 className="font-semibold">Pricing Details</h4>
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Currency</span>
                                <span className="font-medium" data-testid={`pricing-currency-${experience.id}`}>
                                  {(experience as any).currency || 'EUR'}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Deposit Enabled</span>
                                <span className="font-medium" data-testid={`pricing-deposit-enabled-${experience.id}`}>
                                  {((experience as any).depositEnabled || 
                                    ((experience as any).depositAmount && parseFloat((experience as any).depositAmount) > 0) ||
                                    ((experience as any).ticketSkus?.length > 0 && (experience as any).ticketSkus[0]?.depositPerPerson > 0)) 
                                    ? 'Yes' : 'No'}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Deposit Amount</span>
                                <span className="font-medium" data-testid={`pricing-deposit-amount-${experience.id}`}>
                                  {(() => {
                                    // DATA CONTRACT: Fixed deposit amount only (no percentages)
                                    // Check ticketSkus.depositPerPerson first (source of truth)
                                    const skus = (experience as any).ticketSkus || [];
                                    if (skus.length > 0 && skus[0].depositPerPerson && parseFloat(skus[0].depositPerPerson) > 0) {
                                      return formatCurrency(skus[0].depositPerPerson, (experience as any).currency);
                                    }
                                    // Fallback to experience.depositAmount for legacy data
                                    if ((experience as any).depositAmount && parseFloat((experience as any).depositAmount) > 0) {
                                      return formatCurrency((experience as any).depositAmount, (experience as any).currency);
                                    }
                                    // No percentage fallback - DATA CONTRACT enforces fixed amounts only
                                    return 'Not set';
                                  })()}
                                </span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 block">Balance Due (days)</span>
                                <span className="font-medium" data-testid={`pricing-balance-due-${experience.id}`}>
                                  {(experience as any).balanceDueDays || 'Not set'}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Ticket SKUs - Source of Truth for Pricing */}
                          {(experience as any).ticketSkus && Array.isArray((experience as any).ticketSkus) && (experience as any).ticketSkus.length > 0 && (
                            <div className="border rounded-lg p-4 bg-green-50 dark:bg-green-900/20" data-testid={`ticketskus-section-${experience.id}`}>
                              <div className="flex items-center gap-2 mb-3">
                                <DollarSign className="w-5 h-5 text-green-600 dark:text-green-400" />
                                <h4 className="font-semibold">Ticket SKUs (Source of Truth)</h4>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-sm">
                                  <thead>
                                    <tr className="border-b">
                                      <th className="text-left py-2 pr-4">Ticket Name</th>
                                      <th className="text-left py-2 pr-4">Price/Person</th>
                                      <th className="text-left py-2 pr-4">Deposit</th>
                                      <th className="text-left py-2 pr-4">Capacity</th>
                                      <th className="text-left py-2">Sold</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {(experience as any).ticketSkus.map((sku: any, skuIndex: number) => (
                                      <tr key={skuIndex} className="border-b last:border-0" data-testid={`sku-row-${experience.id}-${skuIndex}`}>
                                        <td className="py-2 pr-4 font-medium">{sku.ticketName || 'Unnamed'}</td>
                                        <td className="py-2 pr-4">{formatCurrency(sku.pricePerPerson, (experience as any).currency)}</td>
                                        <td className="py-2 pr-4">{sku.depositPerPerson ? formatCurrency(sku.depositPerPerson, (experience as any).currency) : 'N/A'}</td>
                                        <td className="py-2 pr-4">{sku.ticketCapacity || 0}</td>
                                        <td className="py-2">{sku.soldCount || 0}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}

                          {/* Gallery Images */}
                          {(experience as any).gallery && Array.isArray((experience as any).gallery) && (experience as any).gallery.length > 0 && (
                            <div className="border rounded-lg p-4" data-testid={`gallery-section-${experience.id}`}>
                              <div className="flex items-center gap-2 mb-3">
                                <Image className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                                <h4 className="font-semibold">Gallery Images ({(experience as any).gallery.length})</h4>
                              </div>
                              <div className="grid grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                                {(experience as any).gallery.map((imageUrl: string, index: number) => (
                                  <div 
                                    key={index} 
                                    className="aspect-square rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800"
                                    data-testid={`gallery-image-${experience.id}-${index}`}
                                  >
                                    <img 
                                      src={normalizeImageUrl(imageUrl) || ''} 
                                      alt={`Gallery ${index + 1}`}
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Itinerary */}
                          {(experience as any).itinerary && Array.isArray((experience as any).itinerary) && (experience as any).itinerary.length > 0 && (
                            <div className="border rounded-lg p-4" data-testid={`itinerary-section-${experience.id}`}>
                              <div className="flex items-center gap-2 mb-3">
                                <ListOrdered className="w-5 h-5 text-orange-600 dark:text-orange-400" />
                                <h4 className="font-semibold">Itinerary ({(experience as any).itinerary.length} days)</h4>
                              </div>
                              <div className="space-y-3">
                                {(experience as any).itinerary.map((day: any, dayIndex: number) => (
                                  <div key={dayIndex} className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3" data-testid={`itinerary-day-${experience.id}-${dayIndex}`}>
                                    <div className="font-medium text-sm mb-2">
                                      Day {day.day || dayIndex + 1}: {day.title || 'Untitled'}
                                    </div>
                                    {day.timeSlots && Array.isArray(day.timeSlots) && day.timeSlots.length > 0 && (
                                      <div className="space-y-1 pl-4">
                                        {day.timeSlots.map((slot: any, slotIndex: number) => (
                                          <div key={slotIndex} className="text-xs text-gray-600 dark:text-gray-400">
                                            <span className="font-medium">{slot.time || slot.startTime}:</span> {slot.activity || slot.description}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Rooms Breakdown */}
                          {(experience as any).rooms && Array.isArray((experience as any).rooms) && (experience as any).rooms.length > 0 && (
                            <div className="border rounded-lg p-4" data-testid={`rooms-section-${experience.id}`}>
                              <div className="flex items-center gap-2 mb-3">
                                <Bed className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                                <h4 className="font-semibold">Rooms ({(experience as any).rooms.length})</h4>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-sm">
                                  <thead>
                                    <tr className="border-b">
                                      <th className="text-left py-2 pr-4">Room Name</th>
                                      <th className="text-left py-2 pr-4">Quantity</th>
                                      <th className="text-left py-2">Price/Person</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {(experience as any).rooms.map((room: any, roomIndex: number) => {
                                      // Look up price from ticketSkus by sourceRoomId
                                      const skus = (experience as any).ticketSkus || [];
                                      const matchingSku = skus.find((s: any) => s.sourceRoomId === room.id);
                                      const roomPrice = matchingSku?.pricePerPerson || room.pricePerPerson || room.price || 0;
                                      return (
                                        <tr key={roomIndex} className="border-b last:border-0" data-testid={`room-row-${experience.id}-${roomIndex}`}>
                                          <td className="py-2 pr-4">{room.name || room.roomName || 'Unnamed Room'}</td>
                                          <td className="py-2 pr-4">{room.quantity || room.count || 1}</td>
                                          <td className="py-2">{formatCurrency(roomPrice, (experience as any).currency)}</td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}

                          {/* Roles */}
                          {(experience as any).roles && Array.isArray((experience as any).roles) && (experience as any).roles.length > 0 && (
                            <div className="border rounded-lg p-4" data-testid={`roles-section-${experience.id}`}>
                              <div className="flex items-center gap-2 mb-3">
                                <UserCog className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                                <h4 className="font-semibold">Roles ({(experience as any).roles.length})</h4>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                {(experience as any).roles.map((role: any, roleIndex: number) => (
                                  <div 
                                    key={roleIndex} 
                                    className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3"
                                    data-testid={`role-item-${experience.id}-${roleIndex}`}
                                  >
                                    <div className="font-medium text-sm">{role.name || role.roleName || 'Unnamed Role'}</div>
                                    {role.requirements && (
                                      <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                                        Requirements: {role.requirements}
                                      </div>
                                    )}
                                    {role.description && (
                                      <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                                        {role.description}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      
                      {(experience.status === 'pending' || experience.status === 'pending_approval') && (
                        <div className="border-t pt-4">
                          <div className="mb-3">
                            <Textarea
                              placeholder="Add review notes (optional)..."
                              value={reviewNotes}
                              onChange={(e) => setReviewNotes(e.target.value)}
                              className="mb-3"
                              data-testid={`textarea-review-notes-${experience.id}`}
                            />
                          </div>
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              onClick={() => updateExperienceStatus.mutate({ 
                                id: experience.id, 
                                status: 'approved', 
                                notes: reviewNotes 
                              })}
                              disabled={updateExperienceStatus.isPending}
                              className="bg-green-600 hover:bg-green-700"
                              data-testid={`button-approve-experience-${experience.id}`}
                            >
                              <CheckCircle className="w-4 h-4 mr-1" />
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => updateExperienceStatus.mutate({ 
                                id: experience.id, 
                                status: 'rejected', 
                                notes: reviewNotes 
                              })}
                              disabled={updateExperienceStatus.isPending}
                              data-testid={`button-reject-experience-${experience.id}`}
                            >
                              <XCircle className="w-4 h-4 mr-1" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
                {experiencePagination && experiencePagination.totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-4" aria-label="Experience pages">
                    <Button variant="outline" size="sm" disabled={experiencePage === 1} onClick={() => setExperiencePage(page => page - 1)}>Previous</Button>
                    {Array.from({ length: experiencePagination.totalPages }, (_, index) => index + 1).map(page => (
                      <Button key={page} size="sm" variant={page === experiencePage ? "default" : "outline"} onClick={() => setExperiencePage(page)}>{page}</Button>
                    ))}
                    <Button variant="outline" size="sm" disabled={experiencePage === experiencePagination.totalPages} onClick={() => setExperiencePage(page => page + 1)}>Next</Button>
                  </div>
                )}
              </div>
            );
            })()}
          </TabsContent>

          <TabsContent value="deal-ledger" className="space-y-6">
            {/* Failures first. A payout that did not go through is the only
                thing on this screen that somebody is waiting on. */}
            <AdminFailedPayouts />

            <div>
              <h2 className="text-xl font-semibold">Deal Ledger</h2>
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                Unified record of venue and promotion agreements, booking transactions, and platform payouts.
              </p>
            </div>

            {dealLedgerLoading ? (
              <div className="py-10 text-center">
                <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
              </div>
            ) : (() => {
              const ledgerItems = Array.isArray(dealLedger)
                ? dealLedger.filter((deal): deal is AdminDealLedgerItem => !!(
                    deal
                    && typeof deal === "object"
                    && deal.experience
                    && deal.creator
                    && deal.counterparty
                    && deal.contractType
                  ))
                : [];
              const needle = searchTerm.trim().toLowerCase();
              const filteredDeals = needle
                ? ledgerItems.filter((deal) => [
                    deal.experience.title,
                    deal.creator.name,
                    deal.creator.email,
                    deal.counterparty.name,
                    deal.counterparty.email,
                    deal.dealType,
                    deal.contractType,
                    deal.status,
                  ].filter(Boolean).some((value) => String(value).toLowerCase().includes(needle)))
                : ledgerItems;

              return filteredDeals.length === 0 ? (
                <Card>
                  <CardContent className="py-12 text-center text-gray-500">
                    <Handshake className="mx-auto mb-4 h-12 w-12 opacity-30" />
                    <p className="font-medium">No matching deals</p>
                    <p className="mt-1 text-sm">Agreements and platform transactions will appear here automatically.</p>
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardContent className="overflow-x-auto p-0">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Type</TableHead>
                          <TableHead>Experience</TableHead>
                          <TableHead>Creator</TableHead>
                          <TableHead>Counterparty</TableHead>
                          <TableHead>Agreed Terms</TableHead>
                          <TableHead>Negotiation</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Occurred / Updated</TableHead>
                          <TableHead className="text-right">Proposal</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredDeals.map((deal) => (
                          <TableRow key={`${deal.contractType}-${deal.id}`} data-testid={`deal-ledger-row-${deal.id}`}>
                            <TableCell>
                              <Badge variant="outline">
                                {ledgerTypeLabel(deal.contractType)}
                              </Badge>
                              <p className="mt-1 whitespace-nowrap text-xs text-muted-foreground">{formatDealType(deal.dealType)}</p>
                            </TableCell>
                            <TableCell className="min-w-48 font-medium">{deal.experience.title}</TableCell>
                            <TableCell className="min-w-44">
                              <p>{deal.creator.name}</p>
                              {deal.creator.email && <p className="text-xs text-muted-foreground">{deal.creator.email}</p>}
                            </TableCell>
                            <TableCell className="min-w-44">
                              <p>{deal.counterparty.name}</p>
                              {deal.counterparty.email && <p className="text-xs text-muted-foreground">{deal.counterparty.email}</p>}
                            </TableCell>
                            <TableCell className="min-w-52">{formatDealTerms(deal)}</TableCell>
                            <TableCell className="min-w-56 align-top text-xs">
                              {(() => {
                                const n = deal.negotiation;
                                if (!n) return <span className="text-muted-foreground">—</span>;
                                const original = summariseTerms(n.originalTerms, deal.currency);
                                const current = summariseTerms(n.currentTerms, deal.currency);
                                const changed = original !== current && original !== "—";
                                return (
                                  <div className="space-y-1">
                                    {n.isCountered && (
                                      <Badge className="bg-amber-100 text-amber-800 border-amber-300">Countered</Badge>
                                    )}
                                    {changed && (
                                      <p className="text-muted-foreground">
                                        Opened at <span className="font-medium">{original}</span> → now{" "}
                                        <span className="font-medium text-foreground">{current}</span>
                                      </p>
                                    )}
                                    {n.rounds.length > 0 && (
                                      <ul className="space-y-0.5">
                                        {n.rounds.map((round, i) => (
                                          <li key={i} className="text-muted-foreground">
                                            <span className="capitalize">{round.from}</span> proposed{" "}
                                            <span className="font-medium text-foreground">{summariseTerms(round.terms, deal.currency)}</span>
                                            {" "}({round.status})
                                            {round.note && <span className="block italic">"{round.note}"</span>}
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                    {n.pendingActionBy && (
                                      <p className="text-muted-foreground">Awaiting: <span className="font-medium capitalize">{n.pendingActionBy}</span></p>
                                    )}
                                    {n.declineReason && (
                                      <p className="italic text-muted-foreground">Reason: {n.declineReason}</p>
                                    )}
                                    {!n.isCountered && !changed && n.rounds.length === 0 && !n.pendingActionBy && (
                                      <span className="text-muted-foreground">No counter-offers</span>
                                    )}
                                  </div>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              <LedgerStatusBadge status={deal.status} />
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-muted-foreground">
                              {deal.acceptedAt ? new Date(deal.acceptedAt).toLocaleDateString() : "-"}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setSelectedDeal(deal)}
                                data-testid={`button-deal-details-${deal.id}`}
                              >
                                <FileText className="mr-1 h-3 w-3" />
                                Details
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              );
            })()}
          </TabsContent>

          <TabsContent value="users" className="space-y-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-xl font-semibold">Registered Users</h2>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  Every platform account, including participants who purchased tickets.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor="user-role-filter" className="whitespace-nowrap text-sm">Role:</Label>
                <select
                  id="user-role-filter"
                  value={userRoleFilter}
                  onChange={(event) => setUserRoleFilter(event.target.value)}
                  className="w-full rounded-md border bg-white px-3 py-2 text-sm dark:bg-gray-800 sm:w-auto"
                >
                  <option value="all">All users</option>
                  <option value="participant">Participants</option>
                  <option value="creator">Creators</option>
                  <option value="venue_provider">Venue providers</option>
                  <option value="service_provider">Service providers</option>
                  <option value="promoter">Affiliates</option>
                  <option value="admin">Admins</option>
                </select>
              </div>
            </div>

            <AdminUnfinishedSignups search={searchTerm} />
            <AdminCityHiddenNote hidden={userResponse?.hiddenByCity} one="account" many="accounts" />

            {usersLoading ? (
              <div className="py-8 text-center">
                <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
              </div>
            ) : registeredUsers.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center">
                  <Users className="mx-auto mb-4 h-12 w-12 text-gray-400" />
                  <h3 className="mb-2 text-lg font-medium">No users found</h3>
                  <p className="text-gray-600 dark:text-gray-400">Try another role filter or search term.</p>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Role</TableHead>
                        <TableHead>Participant Profile</TableHead>
                        <TableHead>Venue Listings</TableHead>
                        <TableHead>Tickets</TableHead>
                        <TableHead>Last Booking</TableHead>
                        <TableHead>Joined</TableHead>
                        <TableHead className="text-right">Account Control</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {registeredUsers.map((account) => {
                        const fullName = [account.firstName, account.lastName].filter(Boolean).join(" ");
                        const accountRole = account.role || "participant";
                        const venueListingCount = Number(account.venueListingCount || 0);
                        return (
                          <TableRow key={account.id} data-testid={`user-row-${account.id}`}>
                            <TableCell>
                              <div className="min-w-48">
                                <p className="font-medium">{fullName || account.email?.split("@")[0] || "Unnamed user"}</p>
                                <p className="text-xs text-muted-foreground" data-testid={`user-email-${account.id}`}>
                                  {account.holdingPage === "open"
                                    ? "Set up by a growth manager, no owner yet"
                                    : account.holdingPage === "handed_over"
                                      ? "Handed over. Kept for an old deal room."
                                      : account.email || "No email"}
                                </p>
                                {!!account.businessNames?.length && (
                                  <p className="text-xs font-medium text-gray-700 dark:text-gray-300" data-testid={`user-business-${account.id}`}>{account.businessNames.join(", ")}</p>
                                )}
                                {accountRole !== "participant" && (
                                  <p className="text-xs text-muted-foreground" data-testid={`user-city-${account.id}`}>{account.city || "No city yet"}</p>
                                )}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="secondary">{accountRole.replaceAll("_", " ")}</Badge>
                            </TableCell>
                            <TableCell>
                              {account.hasParticipantProfile ? (
                                <span className="inline-flex items-center text-sm text-green-700"><CheckCircle className="mr-1 h-4 w-4" />Complete</span>
                              ) : accountRole === "participant" ? (
                                <span className="text-sm text-muted-foreground">Not completed</span>
                              ) : (
                                <span className="text-sm text-muted-foreground">Not required for this role</span>
                              )}
                            </TableCell>
                            <TableCell data-testid={`user-venue-listings-${account.id}`}>
                              {accountRole !== "venue_provider" && venueListingCount === 0 ? (
                                <span className="text-sm text-muted-foreground">Not applicable</span>
                              ) : venueListingCount === 0 ? (
                                <div>
                                  <p className="text-sm font-medium text-amber-700 dark:text-amber-400">No venue listing created</p>
                                  <p className="text-xs text-muted-foreground">Account registered only</p>
                                </div>
                              ) : (
                                <div className="min-w-44 space-y-1.5">
                                  <button
                                    type="button"
                                    className="text-left text-sm font-semibold text-primary hover:underline"
                                    onClick={() => openVenueOverview(account.email || fullName)}
                                  >
                                    {venueListingCount} venue {venueListingCount === 1 ? "listing" : "listings"}
                                  </button>
                                  <div className="flex flex-wrap gap-1 text-xs">
                                    {Number(account.venueDraftCount || 0) > 0 && <Badge variant="outline">{account.venueDraftCount} draft</Badge>}
                                    {Number(account.venuePendingCount || 0) > 0 && <Badge className="bg-yellow-100 text-yellow-800">{account.venuePendingCount} pending</Badge>}
                                    {Number(account.venueApprovedCount || 0) > 0 && <Badge className="bg-green-100 text-green-800">{account.venueApprovedCount} approved</Badge>}
                                    {Number(account.venueRejectedCount || 0) > 0 && <Badge variant="destructive">{account.venueRejectedCount} rejected</Badge>}
                                  </div>
                                </div>
                              )}
                            </TableCell>
                            <TableCell>
                              <span className="font-medium">{account.bookingCount}</span>
                              <span className="ml-1 text-xs text-muted-foreground">({account.activeBookingCount} active)</span>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {account.lastBookingAt ? new Date(account.lastBookingAt).toLocaleDateString() : "—"}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {account.createdAt ? new Date(account.createdAt).toLocaleDateString() : "—"}
                            </TableCell>
                            <TableCell className="text-right">
                              <select
                                aria-label={`Role for ${fullName || account.email || account.id}`}
                                value={account.role || "participant"}
                                onChange={(event) => updateUserRole.mutate({ id: account.id, role: event.target.value })}
                                disabled={account.id === user?.id || updateUserRole.isPending}
                                className="rounded-md border bg-white px-2 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:bg-gray-800"
                                title={account.id === user?.id ? "You cannot change your own admin role here" : "Change account role"}
                              >
                                <option value="participant">Participant</option>
                                <option value="creator">Creator</option>
                                <option value="venue_provider">Venue provider</option>
                                <option value="service_provider">Service provider</option>
                                <option value="promoter">Affiliate</option>
                                <option value="admin">Admin</option>
                              </select>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
            <PageControls pagination={userResponse?.pagination} page={userPage} onPage={setUserPage} />
          </TabsContent>

          <TabsContent value="applications" className="space-y-6">
            <div className="flex justify-between items-center">
              <div>
                <h2 className="text-xl font-semibold">Tribe Applications</h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  Simple applications to join specific experience communities (different from detailed participant profiles)
                </p>
              </div>
            </div>

            {applicationsLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
              </div>
            ) : communityApplications.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <Users className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No applications</h3>
                  <p className="text-gray-600 dark:text-gray-400">Community applications will appear here</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {communityApplications.filter((application: any) => 
                  searchTerm === "" || 
                  application.firstName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                  application.lastName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                  application.email.toLowerCase().includes(searchTerm.toLowerCase())
                ).map((application: any) => (
                  <Card key={application.id}>
                    <CardContent className="p-6">
                      <div className="flex justify-between items-start mb-4">
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-2">
                            <h3 className="font-semibold text-lg">{application.firstName} {application.lastName}</h3>
                            {getStatusBadge(application.status)}
                          </div>
                          <p className="text-gray-600 dark:text-gray-400 mb-3">{application.email}</p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                            <div>
                              <strong>Remote Work:</strong> {application.remoteWorkStatus}
                            </div>
                            <div>
                              <strong>Applied:</strong> {new Date(application.createdAt).toLocaleDateString()}
                            </div>
                            <div className="md:col-span-2">
                              <strong>Current Work:</strong> {application.currentWork}
                            </div>
                            <div className="md:col-span-2">
                              <strong>Travel Goals:</strong> {application.travelGoals}
                            </div>
                            <div className="md:col-span-2">
                              <strong>What Drives You:</strong> {application.whatDrivesYou}
                            </div>
                            <div className="md:col-span-2">
                              <strong>Perfect Experience:</strong> {application.perfectExperience}
                            </div>
                            <div className="md:col-span-2">
                              <strong>Community Contribution:</strong> {application.communityContribution}
                            </div>
                          </div>
                          {application.reviewNotes && (
                            <div className="bg-gray-50 dark:bg-gray-800 p-3 rounded-lg mt-3">
                              <p className="text-sm"><strong>Review Notes:</strong> {application.reviewNotes}</p>
                            </div>
                          )}
                        </div>
                      </div>
                      
                      {application.status === 'pending' && (
                        <div className="border-t pt-4">
                          <div className="mb-3">
                            <Textarea
                              placeholder="Add review notes (optional)..."
                              value={reviewNotes}
                              onChange={(e) => setReviewNotes(e.target.value)}
                              className="mb-3"
                            />
                          </div>
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              onClick={() => updateApplicationStatus.mutate({ 
                                id: application.id, 
                                status: 'approved', 
                                notes: reviewNotes 
                              })}
                              disabled={updateApplicationStatus.isPending}
                              className="bg-green-600 hover:bg-green-700"
                            >
                              <UserCheck className="w-4 h-4 mr-1" />
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => updateApplicationStatus.mutate({ 
                                id: application.id, 
                                status: 'rejected', 
                                notes: reviewNotes 
                              })}
                              disabled={updateApplicationStatus.isPending}
                            >
                              <UserX className="w-4 h-4 mr-1" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            <PageControls pagination={applicationResponse?.pagination} page={applicationPage} onPage={setApplicationPage} />
          </TabsContent>

          {/* Venues already had a review queue. Creators had none, which is
              why choosing the Creator role was enough to reach the deal
              tooling. */}
          <TabsContent value="profiles" className="space-y-6">
            <AdminProfiles />
          </TabsContent>

          <TabsContent value="creator-approvals" className="space-y-6">
            <AdminCreatorApprovals />
          </TabsContent>

          <TabsContent value="venues" className="space-y-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-xl font-semibold">Venue Management</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Every saved venue profile appears here, including unfinished drafts, pending reviews, approved listings, and rejected submissions.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor="venue-status-filter" className="whitespace-nowrap text-sm">Status:</Label>
                <select
                  id="venue-status-filter"
                  value={venueStatusFilter}
                  onChange={(event) => setVenueStatusFilter(event.target.value)}
                  className="rounded-md border bg-white px-3 py-2 text-sm dark:bg-gray-800"
                  data-testid="select-venue-status-filter"
                >
                  <option value="all">All venues</option>
                  <option value="draft">Draft / incomplete</option>
                  <option value="pending">Pending review</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                  <option value="archived">Removed (archived)</option>
                </select>
              </div>
            </div>

            <AdminCityHiddenNote hidden={Array.isArray(venueResponse) ? undefined : venueResponse?.hiddenByCity} one="venue" many="venues" />

            {venuesLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
              </div>
            ) : allVenues.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <Building className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
                    No venues found
                  </h3>
                  <p className="text-gray-600 dark:text-gray-400">
                    {searchTerm.trim() ? "Try another search or status." : adminCity.param ? `No venue matches in ${adminCity.param}.` : "There are no venues in the system yet"}
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">Photo</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Location</TableHead>
                        <TableHead>Owner</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Created</TableHead>
                        <TableHead>Capacity</TableHead>
                        <TableHead>Payouts</TableHead>
                        <TableHead>Slot fee</TableHead>
                        <TableHead>Terms</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {allVenues.map((venue) => (
                        <TableRow key={venue.id} data-testid={`venue-row-${venue.id}`}>
                          <TableCell>
                            {getVenueImage(venue) ? (
                              <img
                                src={getVenueImage(venue) || ''}
                                alt={venue.name}
                                className="h-10 w-14 rounded object-cover"
                                data-testid={`venue-photo-${venue.id}`}
                              />
                            ) : (
                              <div className="flex h-10 w-14 items-center justify-center rounded bg-gray-100 dark:bg-gray-800">
                                <Building className="h-4 w-4 text-gray-400" />
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="font-medium" data-testid={`venue-name-${venue.id}`}>
                            {venue.name}
                          </TableCell>
                          <TableCell className="min-w-40 text-sm" data-testid={`venue-location-${venue.id}`}>
                            {(venue as any).city || venue.location || "No city yet"}
                          </TableCell>
                          <TableCell data-testid={`venue-owner-${venue.id}`}>
                            <div className="min-w-44">
                              <p className="font-medium">{venue.ownerName || venue.ownerEmail || "Unknown"}</p>
                              {venue.ownerName && venue.ownerEmail && (
                                <p className="text-xs text-muted-foreground">{venue.ownerEmail}</p>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            {getStatusBadge(venue.status || 'draft')}
                            {isAutoApprovedVenue(venue as any) && (
                              <p className="mt-1 text-xs text-muted-foreground" data-testid={`venue-auto-approved-${venue.id}`}>
                                Automatically, at the end of onboarding
                              </p>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                            {venue.createdAt ? new Date(venue.createdAt).toLocaleDateString() : '-'}
                          </TableCell>
                          {/* Venues carry no rates or payment terms of their own —
                              capacity is what an admin is actually reviewing. */}
                          <TableCell data-testid={`venue-capacity-${venue.id}`}>
                            <span className="text-xs">{venue.capacity ? `${venue.capacity} people` : '-'}</span>
                          </TableCell>
                          {/* Whether this venue can be paid. Asking the owner
                              "did you connect Stripe?" over the phone was the
                              only way to find this out. */}
                          <TableCell data-testid={`venue-payouts-${venue.id}`}>
                            {(() => {
                              const accountId = (venue as any).stripeAccountId;
                              const status = (venue as any).stripeVerificationStatus;
                              if (!accountId) {
                                return <Badge className="bg-gray-100 text-gray-700">Not connected</Badge>;
                              }
                              if (status === "verified") {
                                return <Badge className="bg-green-100 text-green-800">Connected</Badge>;
                              }
                              return <Badge className="bg-amber-100 text-amber-800">Onboarding</Badge>;
                            })()}
                          </TableCell>
                          {/* Great's fee on this venue's slots: its own, or the platform default (122.1). */}
                          <TableCell data-testid={`venue-slot-fee-${venue.id}`}>
                            <AdminVenueSlotFee venue={venue as any} />
                          </TableCell>
                          <TableCell data-testid={`venue-terms-${venue.id}`}>
                            {(venue as any).termsConfirmed ? (
                              <span className="inline-flex items-center text-green-600">
                                <CheckCircle className="w-4 h-4 mr-1" />
                                <span className="text-xs">Confirmed</span>
                              </span>
                            ) : (
                              <span className="text-xs text-gray-400">-</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex gap-2 justify-end">
                              {/* Any venue that is not approved can be approved here: a
                                  draft the owner could not submit, a rejected one, or a
                                  removed (archived) one, which comes back. */}
                              {venue.status !== 'approved' && (
                                <>
                                  <Button
                                    size="sm"
                                    onClick={() => updateVenueStatus.mutate({  
                                      id: venue.id, 
                                      status: 'approved', 
                                      notes: '',
                                      slug: venue.slug
                                    })}
                                    disabled={updateVenueStatus.isPending}
                                    className="bg-green-600 hover:bg-green-700"
                                    data-testid={`button-approve-${venue.id}`}
                                  >
                                    <CheckCircle className="w-4 h-4 mr-1" />
                                    {venue.status === 'draft' ? 'Approve draft' : venue.status === 'archived' ? 'Restore' : 'Approve'}
                                  </Button>
                                </>
                              )}
                              {(venue.status === 'pending' || venue.status === 'approved') && (
                                  <Button
                                    size="sm"
                                    variant="destructive"
                                    onClick={() => {
                                      // Reject is a review with notes; the owner reads them.
                                      // On an approved venue it is Revoke (Tim, 14 Dec: venues
                                      // approve themselves, the admin can take that back). Either
                                      // way the venue is "rejected", which the slot gate refuses.
                                      const notes = window.prompt(venue.status === 'approved'
                                        ? `Why is "${venue.name}" no longer approved? Its slots stop showing. The owner sees this note.`
                                        : `Why is "${venue.name}" not approved? The owner sees this note.`, "");
                                      if (notes === null || notes === undefined) return;
                                      updateVenueStatus.mutate({
                                        id: venue.id,
                                        status: 'rejected',
                                        notes: notes.trim(),
                                        slug: venue.slug
                                      });
                                    }}
                                    disabled={updateVenueStatus.isPending}
                                    data-testid={`button-reject-${venue.id}`}
                                  >
                                    <XCircle className="w-4 h-4 mr-1" />
                                    {venue.status === 'approved' ? 'Revoke' : 'Reject'}
                                  </Button>
                              )}
                              {venue.status === 'approved' && venue.slug && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => window.open(`/v/${venue.slug}`, '_blank')}
                                  data-testid={`button-view-public-${venue.id}`}
                                >
                                  <Eye className="w-4 h-4 mr-1" />
                                  View
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setLocation(`/venue/setup?edit=${venue.id}&from=admin`)}
                                data-testid={`button-edit-${venue.id}`}
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => {
                                  if (confirm(`Delete "${venue.name}"? It is removed for good. If events, offers or slots still use it, it is archived instead and no longer shows anywhere.`)) {
                                    deleteVenue.mutate({ id: venue.id, slug: venue.slug });
                                  }
                                }}
                                disabled={deleteVenue.isPending}
                                data-testid={`button-delete-${venue.id}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
            <PageControls pagination={venuePagination} page={venuePage} onPage={setVenuePage} />
          </TabsContent>

          <AdminVenueOffersTab />

          <TabsContent value="services" className="space-y-6">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-semibold">Service Approvals</h2>
            </div>

            {servicesLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
              </div>
            ) : pendingServices.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <Settings className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No pending services</h3>
                  <p className="text-gray-600 dark:text-gray-400">All services have been reviewed</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {pendingServices.filter((service: any) => 
                  searchTerm === "" || 
                  service.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                  service.serviceType.toLowerCase().includes(searchTerm.toLowerCase())
                ).map((service: any) => (
                  <Card key={service.id}>
                    <CardContent className="p-6">
                      <div className="flex justify-between items-start mb-4">
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-2">
                            <h3 className="font-semibold text-lg">{service.name}</h3>
                            {getStatusBadge(service.status)}
                          </div>
                          <p className="text-gray-600 dark:text-gray-400 mb-3">{service.description}</p>
                          <div className="flex items-center gap-4 text-sm text-gray-500 mb-3">
                            <span>Type: {service.serviceType}</span>
                            <span>Pricing: {service.pricing}</span>
                            <span>Provider: {service.providerName}</span>
                          </div>
                        </div>
                      </div>
                      
                      {service.status === 'pending' && (
                        <div className="border-t pt-4">
                          <div className="mb-3">
                            <Textarea
                              placeholder="Add review notes (optional)..."
                              value={reviewNotes}
                              onChange={(e) => setReviewNotes(e.target.value)}
                              className="mb-3"
                            />
                          </div>
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              onClick={() => updateServiceStatus.mutate({ 
                                id: service.id, 
                                status: 'approved', 
                                notes: reviewNotes 
                              })}
                              disabled={updateServiceStatus.isPending}
                              className="bg-green-600 hover:bg-green-700"
                            >
                              <CheckCircle className="w-4 h-4 mr-1" />
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => updateServiceStatus.mutate({ 
                                id: service.id, 
                                status: 'rejected', 
                                notes: reviewNotes 
                              })}
                              disabled={updateServiceStatus.isPending}
                            >
                              <XCircle className="w-4 h-4 mr-1" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            <PageControls pagination={serviceResponse?.pagination} page={servicePage} onPage={setServicePage} />
          </TabsContent>

          <TabsContent value="venue-calendars" className="space-y-6">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-semibold">Venue Availability Calendars</h2>
            </div>
            <AdminVenueCalendar />
          </TabsContent>

          {/* Copy and media that would otherwise need a deploy to change. */}
          <TabsContent value="drafts" className="space-y-6">
            <AdminDrafts />
          </TabsContent>

          {/* Platform starter ideas with no host until someone takes them (board ST1). */}
          <TabsContent value="starter-ideas" className="space-y-6">
            <AdminStarterIdeas />
          </TabsContent>

          <TabsContent value="payments" className="space-y-6">
            <AdminPayoutOverview />
            <AdminPaymentDifferences />
            {/* Great's fee on venue slots: the platform default (122.1). */}
            <AdminSlotFeeDefaults />
          </TabsContent>

          <TabsContent value="content" className="space-y-6">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-semibold">Site Content</h2>
            </div>
            <AdminTutorialVideos />
          </TabsContent>
        </Tabs>
      </div>

      <DealProposalDialog deal={selectedDeal} onClose={() => setSelectedDeal(null)} />
    </div>
  );
}

/**
 * One agreement, in full.
 *
 * The ledger row is a summary — it has to fit a table. This is the proposal
 * itself: every term either side put on the table, in the order they put it
 * there, so an admin arbitrating a dispute is reading the same numbers the two
 * parties are.
 */
function DealProposalDialog({
  deal,
  onClose,
}: {
  deal: AdminDealLedgerItem | null;
  onClose: () => void;
}) {
  if (!deal) return null;

  const rounds = deal.negotiation?.rounds ?? [];
  const openedWith = deal.negotiation?.originalTerms;
  const standsAt = deal.negotiation?.currentTerms ?? deal.terms;
  const termEntries = Object.entries(standsAt || {});

  return (
    <Dialog open={!!deal} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto" data-testid="dialog-deal-proposal">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {ledgerTypeLabel(deal.contractType)}
            <Badge variant="outline">{formatDealType(deal.dealType)}</Badge>
            <LedgerStatusBadge status={deal.status} />
          </DialogTitle>
          <DialogDescription>{deal.experience.title}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 text-sm">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Creator</p>
              <p className="font-medium">{deal.creator.name}</p>
              {deal.creator.email && <p className="text-muted-foreground">{deal.creator.email}</p>}
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Counterparty ({formatDealType(deal.counterparty.role)})
              </p>
              <p className="font-medium">{deal.counterparty.name}</p>
              {deal.counterparty.email && <p className="text-muted-foreground">{deal.counterparty.email}</p>}
            </div>
          </div>

          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Agreed terms</p>
            <p className="font-medium">{formatDealTerms(deal)}</p>
            {openedWith && summariseTerms(openedWith, deal.currency) !== summariseTerms(standsAt, deal.currency) && (
              <p className="mt-1 text-muted-foreground">
                Opened at <span className="font-medium">{summariseTerms(openedWith, deal.currency)}</span>
                {" → now "}
                <span className="font-medium text-foreground">{summariseTerms(standsAt, deal.currency)}</span>
              </p>
            )}
          </div>

          {/* Every field the two sides actually agreed on, not just the headline
              number the table has room for. */}
          <div>
            <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">Terms recorded</p>
            <div className="rounded-lg border">
              <Table>
                <TableBody>
                  {termEntries.length === 0 ? (
                    <TableRow>
                      <TableCell className="text-muted-foreground">No terms recorded on this agreement.</TableCell>
                    </TableRow>
                  ) : (
                    termEntries.map(([key, value]) => (
                      <TableRow key={key}>
                        <TableCell className="w-1/2 align-top text-muted-foreground">{formatDealType(key)}</TableCell>
                        <TableCell className="align-top font-medium break-words">
                          {value === null || value === undefined || value === ""
                            ? "—"
                            : typeof value === "object"
                              ? JSON.stringify(value)
                              : String(value)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>

          {rounds.length > 0 && (
            <div>
              <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">Negotiation history</p>
              <ol className="space-y-2">
                {rounds.map((round, index) => (
                  <li key={index} className="rounded-lg border p-3" data-testid={`deal-round-${index}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium capitalize">{round.from}</span>
                      <span className="text-muted-foreground">proposed</span>
                      <span className="font-medium">{summariseTerms(round.terms, deal.currency)}</span>
                      <Badge variant="outline">{formatDealType(round.status)}</Badge>
                      {round.at && (
                        <span className="text-xs text-muted-foreground">{new Date(round.at).toLocaleString()}</span>
                      )}
                    </div>
                    {round.note && <p className="mt-1 italic text-muted-foreground">{round.note}</p>}
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {deal.negotiation?.pendingActionBy && (
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Awaiting</p>
                <p className="font-medium capitalize">{deal.negotiation.pendingActionBy}</p>
              </div>
            )}
            {deal.negotiation?.declineReason && (
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Decline reason</p>
                <p className="font-medium">{deal.negotiation.declineReason}</p>
              </div>
            )}
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Accepted / updated</p>
              <p className="font-medium">
                {deal.acceptedAt ? new Date(deal.acceptedAt).toLocaleString() : "Not yet accepted"}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Currency</p>
              <p className="font-medium uppercase">{deal.currency}</p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PageControls({ pagination, page, onPage }: { pagination?: { totalPages:number }; page:number; onPage:(page:number)=>void }) {
  if (!pagination || pagination.totalPages <= 1) return null;
  const pages = Array.from({ length: pagination.totalPages }, (_, index) => index + 1).filter(value => value === 1 || value === pagination.totalPages || Math.abs(value - page) <= 2);
  return <div className="flex flex-wrap items-center justify-center gap-2 pt-4"><Button size="sm" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>Previous</Button>{pages.map(value => <Button key={value} size="sm" variant={value === page ? "default" : "outline"} onClick={() => onPage(value)}>{value}</Button>)}<Button size="sm" variant="outline" disabled={page === pagination.totalPages} onClick={() => onPage(page + 1)}>Next</Button></div>;
}

/**
 * "Hide from public" (66.20e): takes an internal test out of the homepage,
 * Explore and every public list. Cancels and refunds nothing; the event page
 * still opens from its link.
 */
function AdminHideFromPublic({ experienceId, hidden }: { experienceId: string; hidden: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: async (next: boolean) =>
      (await apiRequest("PATCH", `/api/admin/experiences/${experienceId}/visibility`, { hiddenFromPublic: next })).json(),
    onSuccess: (_data, next) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] });
      queryClient.invalidateQueries({ queryKey: ["/api/experiences?includeParticipants=true"] });
      toast({ title: next ? "Hidden from public" : "Visible to the public again", description: next ? "Nothing was cancelled or refunded. The event page still opens from its link." : undefined });
    },
    onError: (error: any) => toast({ title: "Could not change the visibility", description: error?.message, variant: "destructive" }),
  });
  return (
    <label className="inline-flex items-center gap-1" title="Leaves the event out of the homepage, Explore and public lists. Cancels and refunds nothing.">
      <input
        type="checkbox"
        checked={hidden}
        disabled={save.isPending}
        onChange={(event) => save.mutate(event.target.checked)}
        data-testid={`checkbox-hide-from-public-${experienceId}`}
      />
      Hide from public
    </label>
  );
}

/** The event's city, changeable by an admin in place (66.24). */
function AdminEventCity({ experienceId, city }: { experienceId: string; city: string | null }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: async (next: string) => (await apiRequest("PATCH", `/api/admin/experiences/${experienceId}/city`, { city: next })).json(),
    onSuccess: (_data, next) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/experiences"] });
      queryClient.invalidateQueries({ queryKey: ["/api/cities"] });
      toast({ title: `City set to ${next}` });
    },
    onError: (error: any) => toast({ title: "Could not set the city", description: error?.message, variant: "destructive" }),
  });
  const options = Array.from(new Set([...LIVE_CITIES.map((live) => live.name), ...(city ? [city] : [])]));
  return (
    <label className="inline-flex items-center gap-1">
      City:
      <select
        className="rounded border border-gray-300 bg-white px-1 py-0.5 text-xs dark:bg-gray-800"
        value={city ?? ""}
        disabled={save.isPending}
        onChange={(event) => event.target.value && save.mutate(event.target.value)}
        aria-label="City of this event"
        data-testid={`select-admin-event-city-${experienceId}`}
      >
        {!city && <option value="">Not set</option>}
        {options.map((name) => (
          <option key={name} value={name}>{name}</option>
        ))}
      </select>
    </label>
  );
}

function AdminVenueOffersTab() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [page, setPage] = useState(1);

  const adminCity = useAdminCity();
  const { data: response, isLoading } = useQuery<PaginatedList<any>>({
    queryKey: ["/api/admin/venue-offers", page, adminCity.param],
    queryFn: async () => (await apiRequest("GET", adminCity.withCity(`/api/admin/venue-offers?page=${page}&pageSize=10`))).json(),
  });
  const rows = Array.isArray(response?.items) ? response.items : [];

  const approveMutation = useMutation({
    mutationFn: (offerId: string) => apiRequest("POST", `/api/admin/venue-offers/${offerId}/approve`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/venue-offers"] });
      toast({ title: "Offer approved", description: "The creator can now see and respond to this offer." });
    },
    onError: () => toast({ title: "Error", description: "Failed to approve offer.", variant: "destructive" }),
  });

  const rejectMutation = useMutation({
    mutationFn: (offerId: string) => apiRequest("POST", `/api/admin/venue-offers/${offerId}/reject`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/venue-offers"] });
      toast({ title: "Offer declined", description: "The offer has been declined." });
    },
    onError: () => toast({ title: "Error", description: "Failed to decline offer.", variant: "destructive" }),
  });

  return (
    <TabsContent value="venue-offers" className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-xl font-semibold">Venue Offer Backlog</h2>
        <Badge variant="secondary">{response?.pagination?.total ?? 0} queued</Badge>
      </div>

      <Card className="border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/30">
        <CardContent className="py-4 text-sm text-blue-900 dark:text-blue-100">
          Venue bids now go straight to the creator — admins no longer approve negotiations.
          Anything listed here was submitted before that change and is still hidden from its
          creator. Release it to put it in their Venue Offers tab.
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="text-center py-8">
          <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto" />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <CardContent className="text-center py-12">
            <CheckCircle className="w-12 h-12 text-gray-400 mx-auto mb-4" />
            <p className="text-gray-600 dark:text-gray-400">
              Nothing queued — venue bids reach creators directly.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {rows.map((row: any) => {
            const offer = row.offer ?? row;
            const venue = row.venue;
            const experience = row.experience;
            const terms = offer.terms ?? {};
            return (
              <Card key={offer.id}>
                <CardContent className="p-6">
                  <div className="flex flex-col md:flex-row md:items-start gap-4">
                    <div className="flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold">{venue?.name ?? "Unknown Venue"}</span>
                        <Badge variant="outline" className="text-xs">{getVenueDealLabel(offer.model, dealSymbol(offer.currency))}</Badge>
                        <Badge variant="secondary" className="text-xs">Hidden from creator</Badge>
                      </div>
                      <p className="text-sm text-gray-500">
                        Bidding on: <span className="font-medium text-gray-700 dark:text-gray-300">{experience?.title ?? offer.experienceId}</span>
                      </p>
                      {venue?.location && (
                        <p className="text-sm text-gray-500">{venue.location}</p>
                      )}
                      {Object.keys(terms).length > 0 && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Terms:{" "}
                          {terms.fixedFee != null && `€${terms.fixedFee} flat fee`}
                          {terms.perHeadAmount != null && `€${terms.perHeadAmount} / head`}
                          {terms.minimumSpend != null && `min spend €${terms.minimumSpend}`}
                          {terms.revenueSharePct != null && `${terms.revenueSharePct}% revenue share`}
                          {terms.accessFee != null && `access fee €${terms.accessFee}`}
                        </p>
                      )}
                      {offer.message && (
                        <p className="text-sm italic text-gray-500">"{offer.message}"</p>
                      )}
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Button
                        size="sm"
                        className="bg-green-600 hover:bg-green-700 text-white"
                        disabled={approveMutation.isPending || rejectMutation.isPending}
                        onClick={() => approveMutation.mutate(offer.id)}
                      >
                        <CheckCircle className="w-4 h-4 mr-1" />
                        Send to Creator
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={approveMutation.isPending || rejectMutation.isPending}
                        onClick={() => rejectMutation.mutate(offer.id)}
                      >
                        <XCircle className="w-4 h-4 mr-1" />
                        Decline
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <PageControls pagination={response?.pagination} page={page} onPage={setPage} />
    </TabsContent>
  );
}
