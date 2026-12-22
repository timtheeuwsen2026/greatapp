import { AppPushTokenSync } from "@/components/AppPushTokenSync";
import { useEffect, useRef } from "react";
import { Switch, Route, Redirect, useLocation } from "wouter";
import { AuthProvider } from "@/contexts/AuthContext";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import AuthPage from "@/pages/auth";
import ResetPasswordPage from "@/pages/reset-password";
import Home from "@/pages/home";
import SwipePage from "@/pages/swipe";
import { LIVE_CITIES } from "@shared/cities";
import ExperienceDetails from "@/pages/experience-details";
import AdminDashboard from "@/pages/admin-dashboard";
import GrowthPartnersPage from "@/pages/growth-partners";
import ClaimPage from "@/pages/claim-page";
import CreatorDashboard from "@/pages/creator-dashboard";
import CommunityHub from "@/pages/community-hub";
import VenueDashboard from "@/pages/venue-dashboard";
import VenueOrderSheet from "@/pages/venue-order-sheet";
import VenueSlotGuests from "@/pages/venue-slot-guests";
import { OrganiserShell } from "@/components/dashboard/OrganiserShell";
import DashboardEventOrders from "@/pages/dashboard-event-orders";
import DashboardOrders from "@/pages/dashboard-orders";
import PlanPage from "@/pages/plan";
import IdeaPage from "@/pages/idea-page";
import DashboardAsPartner from "@/pages/dashboard-as-partner";
import VenueDealAgreement from "@/pages/venue-deal-agreement";
import ServiceProviderDashboard from "@/pages/service-provider-dashboard";
import SimpleCreatorProfileSetup from "@/pages/simple-creator-profile-setup";
import ParticipantProfileSetup from "@/pages/participant-profile-setup";
import Checkout from "@/pages/checkout";
import ServiceProviderSetup from "@/pages/service-provider-setup";
import Venues from "@/pages/venues";
import Services from "@/pages/services";
import Community from "@/pages/community";
import CommunityProfile from "@/pages/community-profile";
import { RouteErrorBoundary } from "@/components/route-error-boundary";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import Experiences from "@/pages/experiences";
import AITravel from "@/pages/ai-travel";
import NotFound from "@/pages/not-found";
import WhyUs from "@/pages/why-us";
import UserFlowDemo from "@/pages/user-flow-demo";
import ProfileSetupDemo from "@/pages/profile-setup-demo";
import ProfileSetup from "@/pages/profile-setup";
import CreatorSetupDemo from "@/pages/creator-setup-demo";
import CreatorDemo from "@/pages/creator-demo";
import Creator from "@/pages/creator";
import RevenueCalculatorDemo from "@/pages/revenue-calculator-demo";
import ModularPricingDemo from "@/pages/modular-pricing-demo";
import RoleBasedPricingDemo from "@/pages/role-based-pricing-demo";
import HowItWorks from "@/pages/how-it-works";
import HowItWorksPartners from "@/pages/how-it-works-partners";
import PartnerTutorial from "@/pages/partner-tutorial";
import PartnerToolingGate from "@/components/PartnerToolingGate";
import Navigation from "@/components/navigation";

/**
 * A page that is only for verified partners, with the nav kept.
 *
 * The gated pages below render their own `<Navigation />` inside themselves, so
 * wrapping them in the gate alone left a refused visitor on a bare card with no
 * way back to the rest of the site. This puts the nav outside the gate, where
 * it belongs — a refusal is a fork in the road, not a dead end.
 */
function PartnerOnly({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-white dark:bg-gray-950">
      <Navigation />
      <PartnerToolingGate>{children}</PartnerToolingGate>
    </div>
  );
}
import DealsPage from "@/pages/deals";
import { appStartRedirect, useAppMode, useAppModeShellSync } from "@/lib/appMode";
import { nativeApp } from "@/lib/nativeApp";
import Profile from "@/pages/profile";
import Bookings from "@/pages/bookings";
import TravelerBookings from "@/pages/TravelerBookings";
import EventCheckIn from "@/pages/event-check-in";
import VenueHome from "@/pages/venue-home";
import PartnerHome from "@/pages/partner-home";
import CollabOpportunities from "@/pages/collab-opportunities";
import MatchPage from "@/pages/match";
import BusinessHome from "@/pages/business-home";
import { b2bPlanHref } from "@/lib/b2bPlan";
import { useAuth } from "@/hooks/useAuth";
import PlacesNearYou from "@/pages/places-near-you";
import CollabInvitePage from "@/pages/collab-invite";
import EventPartnerInvitePage from "@/pages/event-partner-invite";
import BookingSuccess from "@/pages/booking-success";
import RecruitSquad from "@/pages/recruit-squad";
import EventInvite from "@/pages/event-invite";
import CreatorHome from "@/pages/creator-home";
import CreatorEarnings from "@/pages/creator-earnings";
import MyExperiences from "@/pages/my-experiences";
import UserDashboard from "@/pages/user-dashboard";
import EventBuilderPage from "@/pages/event-builder";
import CreateExperiencePage from "@/pages/create-experience";
import ReservationsDashboard from "@/pages/reservations";
import PublicVenuePage from "@/pages/public-venue-page";
import { BrandProfilePage, CommunityProfilePage } from "@/pages/partner-profile";
import About from "@/pages/about";
import AdminAPIConsole from "@/pages/admin-api-console";
import PromoterDashboard from "@/pages/promoter";
import PromoterProfileSetup from "@/pages/promoter-profile-setup";
import SponsorProfileSetup from "@/pages/sponsor-profile-setup";
import PromoterExperiencePool from "@/pages/promoter-experience-pool";
import AdminPromotersPage from "@/pages/admin-promoters";
import AdminPromoterDetailPage from "@/pages/admin-promoter-detail";
import { usePromoterAttribution } from "@/hooks/usePromoterAttribution";
import Messages from "@/pages/messages";
import { PersistentChatDrawer } from "@/components/PersistentChatDrawer";
import EmailPreferencesPage from "@/pages/email-preferences";
import UnsubscribePage from "@/pages/unsubscribe";
import VenueListingTypeGate, { VenueProfileSetupRoute } from "@/components/VenueListingTypeGate";
import VenueOnboardingGate from "@/components/VenueOnboardingGate";
import VenueInvitePage from "@/pages/venue-invite";
import PartnerInvitePage from "@/pages/partner-invite";
import Terms from "@/pages/terms";
import Privacy from "@/pages/privacy";

// Keep routed component types at module scope. Defining them inside Router makes
// React remount the active page whenever Router rerenders (for example, when the
// window regains focus after the native file picker closes).
// Every legacy "create" URL (/journey-builder, /create-trip, …) is linked from a
// dozen pages and emails. They all mean "start making an event", which now
// begins in Create experience. An edit link keeps going to the builder: it is
// about an event that already exists, not a new one.
function RedirectToEventBuilder() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    const edit = new URLSearchParams(window.location.search).get('edit');
    setLocation(edit ? `/event-builder?edit=${encodeURIComponent(edit)}` : '/create-experience');
  }, [setLocation]);
  return <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
}

function RedirectToCreatorProfileSetup() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLocation('/creator/profile-setup');
  }, [setLocation]);
  return <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
}

function RedirectToCreator() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLocation('/creator');
  }, [setLocation]);
  return <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
}

// The B2B Plan tab: the role's events or Schedule until B2B2 is built.
function BusinessPlanRedirect() {
  const [, setLocation] = useLocation();
  const { user, isLoading } = useAuth();
  // The Plan of the role in use: a venue's Schedule, an organiser's events.
  const { mode } = useAppMode((user as any)?.roles ?? null, user as any);

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      setLocation(`/login?returnTo=${encodeURIComponent('/business/plan')}`);
      return;
    }
    setLocation(b2bPlanHref((user as any).roles, mode), { replace: true });
  }, [isLoading, user, mode, setLocation]);
  return <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
}

function RedirectToExperiences() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLocation('/experiences');
  }, [setLocation]);
  return <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
}

function Router() {
  // Capture promoter attribution from ?ref= URL params on any page
  usePromoterAttribution();

  return (
    <Switch>
      <Route path="/login" component={AuthPage} />
      <Route path="/reset-password" component={ResetPasswordPage} />
      <Route path="/email-preferences" component={EmailPreferencesPage} />
      <Route path="/unsubscribe" component={UnsubscribePage} />
      {/* The homepage, the same for everyone, logged in or not (Tim, 14 Dec).
          The logo leads here. Swipe is the participants' first tab at /swipe. */}
      <Route path="/" component={Home} />
      <Route path="/swipe" component={SwipePage} />
      <Route path="/welcome">{() => <Redirect to="/" replace />}</Route>
      {/* Each city has its own address (66.24): /amsterdam, /barcelona. */}
      {LIVE_CITIES.map((city) => (
        <Route key={city.slug} path={`/${city.slug}`} component={Home} />
      ))}

      {/* Homepage CTA Routes - Redirects */}
      <Route path="/create-trip" component={RedirectToEventBuilder} />
      <Route path="/trips" component={RedirectToExperiences} />
      <Route path="/venues/new" component={VenueListingTypeGate} />
      {/* Private claim link emailed by "Invite External Venue" */}
      <Route path="/venue-invite/:token" component={VenueInvitePage} />
      {/* Private claim link emailed by the B2B promoter invite */}
      <Route path="/partner-invite/:token" component={PartnerInvitePage} />
      {/* A Partners-step invite. Its own path because /partner-invite/:token
          resolves against promotion_deals, which is a different record with a
          counter-proposal and Stripe flow of its own. */}
      <Route path="/invite/:token" component={EventPartnerInvitePage} />
      {/* Growth managers set partners up here; the owner takes a page over with its link (point 123). */}
      <Route path="/growth" component={GrowthPartnersPage} />
      <Route path="/claim/:token" component={ClaimPage} />
      {/* A direct invite sent from a Collab Idea, usually pasted into a DM. */}
      <Route path="/collab-invite/:token" component={CollabInvitePage} />

      <Route path="/experiences" component={Experiences} />
      <Route path="/experience/:id" component={ExperienceDetails} />
      <Route path="/experiences/:id" component={ExperienceDetails} />
      <Route path="/admin" component={AdminDashboard} />
      <Route path="/creator-dashboard" component={CreatorDashboard} />
      <Route path="/community-hub" component={CommunityHub} />
      <Route path="/messages" component={Messages} />
      {/* Venues get the same hard gate creators already had. The dashboard is
          the right destination — it was just reachable before the profile that
          gives it anything to show. */}
      <Route path="/venue-dashboard/orders/:experienceId" component={VenueOrderSheet} />
      {/* The guest list of one slot date, from Schedule (Tim, 122.7). */}
      <Route path="/venue-dashboard/slots/:slotId/guests" component={VenueSlotGuests} />
      {/* The new organiser dashboard (Tim, point 60, boards D1 to D5): My events and Orders (D2) first. */}
      <Route path="/dashboard/events/:experienceId/orders" component={DashboardEventOrders} />
      {/* One event, with its tabs Orders | People | Details (29 Nov). */}
      <Route path="/dashboard/events/:experienceId" component={DashboardEventOrders} />
      {/* Orders in the organiser menu (29 Nov): every event, each opening its Orders. */}
      <Route path="/dashboard/orders" component={DashboardOrders} />
      {/* My events is the event cards of the dashboard, inside the same menu (27 Nov, point 5). */}
      <Route path="/dashboard/events">{() => <Redirect to="/creator-dashboard?tab=experiences" replace />}</Route>
      {/* Plan tab of the app (board PL1): tickets, ideas you're in on, drafts. */}
      <Route path="/plan" component={PlanPage} />
      {/* One idea: I'm in with dates, or the owner's view (boards SW2, U8, SW4). */}
      <Route path="/ideas/:id" component={IdeaPage} />
      <Route path="/dashboard/as-partner" component={DashboardAsPartner} />
      {/* Promote and Settings open inside the organiser menu, which stays visible (27 Nov, point 5). */}
      <Route path="/dashboard/promote">{() => <OrganiserShell><PromoterDashboard /></OrganiserShell>}</Route>
      <Route path="/dashboard/settings">{() => <OrganiserShell><Profile /></OrganiserShell>}</Route>
      <Route path="/dashboard">{() => <Redirect to="/creator-dashboard" replace />}</Route>
      <Route path="/venue-dashboard">
        <VenueOnboardingGate><VenueDashboard /></VenueOnboardingGate>
      </Route>
      {/* The agreed venue deal as a contract (Tim 57, board D3), for both sides. */}
      <Route path="/deals/venue/:experienceId" component={VenueDealAgreement} />
      {/* One Deals page for every role (Tim, point 91; boards B2B3 and D3):
          the list, one deal room, or an email invite to a venue not on Great. */}
      <Route path="/deals/invite/:inviteId" component={DealsPage} />
      <Route path="/deals/:roomId" component={DealsPage} />
      <Route path="/deals" component={DealsPage} />
      <Route path="/service-provider-dashboard" component={ServiceProviderDashboard} />
      <Route path="/promoter" component={PromoterDashboard} />
      <Route path="/promoter/profile-setup" component={PromoterProfileSetup} />
      {/* Sponsor/Brand standing preferences — the inverse questions to the
          affiliate's, which is why it is its own profile. Not role-gated: a
          brand sponsoring events is not a separate account type. */}
      <Route path="/sponsor/profile-setup" component={SponsorProfileSetup} />
      <Route path="/my-referrals" component={() => { window.location.replace('/my-impact'); return null; }} />
      <Route path="/my-impact" component={PromoterDashboard} />
      <Route path="/promoter/experience-pool" component={PromoterExperiencePool} />
      <Route path="/reservations" component={ReservationsDashboard} />
      {/* Standardized Setup Page Routes */}
      <Route path="/creator-profile-setup" component={SimpleCreatorProfileSetup} />
      <Route path="/participant-profile-setup" component={ParticipantProfileSetup} />
      <Route path="/venue-profile-setup" component={VenueListingTypeGate} />
      <Route path="/service-provider-setup" component={ServiceProviderSetup} />
      
      {/* Legacy Routes - Redirect to standardized routes */}
      <Route path="/creator/setup" component={SimpleCreatorProfileSetup} />
      <Route path="/conversational-creator-setup" component={SimpleCreatorProfileSetup} />
      <Route path="/conversational-creator-setup-v2" component={SimpleCreatorProfileSetup} />
      <Route path="/participant/setup" component={ParticipantProfileSetup} />
      <Route path="/conversational-profile" component={RedirectToCreatorProfileSetup} />
      <Route path="/venue/setup" component={VenueListingTypeGate} />
      <Route path="/service-provider/setup" component={ServiceProviderSetup} />
      
      <Route path="/checkout/:id" component={Checkout} />
      <Route path="/booking-success" component={BookingSuccess} />
      <Route path="/recruit" component={RecruitSquad} />
      <Route path="/community/profile/:userId" component={CommunityProfile} />
      <Route path="/event/:id" component={EventInvite} />
      <Route path="/creator" component={CreatorHome} />
      {/* Venue Home: the same two-step entry creators already had. The
          avatar menu used to drop a venue owner straight into nine tabs. */}
      <Route path="/venue">
        <VenueOnboardingGate><VenueHome /></VenueOnboardingGate>
      </Route>
      {/* Partner Home: third sibling to the two above. Reached by any account
          holding at least one partner deal — a relationship rather than a role,
          so there is no gate here beyond being signed in. */}
      <Route path="/partner" component={PartnerHome} />
      <Route path="/collab-opportunities" component={CollabOpportunities} />
      {/* The B2B tab bar (point 79, board T1): Home, Match, Plan, Deals,
          Promote. Same routes as "b2bTabBar" in public/app-config.json. Match
          is the swipe stack (Tim, 14 Dec); /collab-opportunities stays for old
          links. Plan goes to the role's events or Schedule until B2B2 is built. */}
      <Route path="/business/plan" component={BusinessPlanRedirect} />
      <Route path="/business" component={BusinessHome} />
      <Route path="/match" component={MatchPage} />
      {/* Places near you from OpenStreetMap (board ST4). */}
      <Route path="/places" component={PlacesNearYou} />
      {/* B2B negotiation, deliberately not under /messages: that inbox is
          the event's participant chat and this is two businesses agreeing money. */}
      <Route path="/deal-rooms/:id">{(params) => <Redirect to={`/deals/${params.id}`} replace />}</Route>
      <Route path="/deal-rooms">{() => <Redirect to="/deals" replace />}</Route>
      {/* The Creator Earnings Model runs the live engine — every deal type, the
          configured fee, a full worked breakdown. Same reason as above. */}
      <Route path="/creator/earnings">
        <PartnerOnly><CreatorEarnings /></PartnerOnly>
      </Route>
      <Route path="/creator/profile-setup" component={SimpleCreatorProfileSetup} />
      <Route path="/venue/profile-setup" component={VenueListingTypeGate} />
      <Route path="/service/profile-setup" component={ServiceProviderSetup} />
      <Route path="/venues" component={Venues} />
      <Route path="/v/:slug" component={PublicVenuePage} />
      <Route path="/communities/:userId" component={CommunityProfilePage} />
      <Route path="/brands/:userId" component={BrandProfilePage} />
      {/* The one event page (Tim, 2 and 5 Dec): /e/<slug> for everyone, and
          /experiences/<id> opens the same page and moves the address here. */}
      <Route path="/e/:slugOrId" component={ExperienceDetails} />
      <Route path="/services" component={Services} />
      
      {/* Create experience: the idea phase, then the builder. */}
      <Route path="/create-experience" component={CreateExperiencePage} />
      {/* Event Builder Route */}
      <Route path="/event-builder/:draftId?" component={EventBuilderPage} />
      
      {/* Legacy routes - redirect to /event-builder */}
      <Route path="/journey-builder" component={RedirectToEventBuilder} />
      <Route path="/journey-builder-complete" component={RedirectToEventBuilder} />
      <Route path="/journey-builder-basic" component={RedirectToEventBuilder} />
      <Route path="/journey-builder-v2" component={RedirectToEventBuilder} />
      <Route path="/create-experience-demo" component={RedirectToEventBuilder} />
      <Route path="/community" component={Community} />
      <Route path="/ai-travel" component={AITravel} />
      <Route path="/why-us" component={WhyUs} />
      <Route path="/user-flow-demo" component={UserFlowDemo} />
      <Route path="/profile-setup-demo" component={ProfileSetupDemo} />
      <Route path="/profile-setup" component={ProfileSetup} />
      <Route path="/creator-setup-demo" component={CreatorSetupDemo} />
      <Route path="/creator-demo">
        <RouteErrorBoundary fallbackRoute="/creator-dashboard" fallbackText="Organiser Dashboard">
          <CreatorDemo />
        </RouteErrorBoundary>
      </Route>
      <Route path="/creator-onboarding" component={RedirectToCreator} />
      {/* Pricing surfaces, behind the partner gate.
          Each of these renders the commercial model — deal types, the exact
          platform fee, a working revenue breakdown — and each was reachable by
          URL with no account at all, which is the same exposure the public
          partner page had. The gate is server-decided (GET /api/partner-access),
          so this is not security by obscurity. */}
      <Route path="/revenue-calculator-demo">
        <PartnerOnly><RevenueCalculatorDemo /></PartnerOnly>
      </Route>
      <Route path="/modular-pricing-demo">
        <PartnerOnly><ModularPricingDemo /></PartnerOnly>
      </Route>
      <Route path="/role-based-pricing-demo">
        <PartnerOnly><RoleBasedPricingDemo /></PartnerOnly>
      </Route>
      {/* Ordered before the participant page: wouter matches in order. */}
      {/* The full commercial model, behind the partner gate. The public
          page below is the reduced version and stays open. */}
      <Route path="/tutorials/partners" component={PartnerTutorial} />
      <Route path="/how-it-works/partners" component={HowItWorksPartners} />
      <Route path="/how-it-works" component={HowItWorks} />
      <Route path="/profile" component={Profile} />
      <Route path="/bookings" component={Bookings} />
      <Route path="/my-bookings" component={TravelerBookings} />
      {/* The organiser door list: check people in and hand over add-ons. */}
      <Route path="/events/:id/check-in" component={EventCheckIn} />
      <Route path="/my-experiences" component={MyExperiences} />
      <Route path="/user-dashboard" component={UserDashboard} />
      {/* The old role-switch test page: roles change only in the profile menu now. */}
      <Route path="/role-switch-test">{() => <Redirect to="/profile" replace />}</Route>
      <Route path="/event-builder" component={EventBuilderPage} />
      <Route path="/event-builder/:draftId" component={EventBuilderPage} />
      <Route path="/about" component={About} />

      {/* Legal — linked from the mandatory consent checkboxes across the signup,
          Event Builder, and Venue Builder flows, so these must stay public. */}
      <Route path="/terms" component={Terms} />
      <Route path="/privacy" component={Privacy} />

      <Route path="/admin/api-console" component={AdminAPIConsole} />
      <Route path="/admin/promoters" component={AdminPromotersPage} />
      <Route path="/admin/promoters/:promoterId" component={AdminPromoterDetailPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

// The app's tab bar follows the mode on every load (point 91).
function AppModeSync() {
  const { user, isLoading, isAuthenticated } = useAuth();
  useAppModeShellSync(user as any, isLoading, isAuthenticated);
  // In an app build that draws the B2B tab bar, a business mode that opens
  // on "/" lands on the mode's home (/business) instead of the homepage under
  // the B2B tabs. Only the first page of the visit: the logo still opens the
  // homepage afterwards (Tim, 14 Dec). Builds without setTabBar are left alone.
  const [location, setLocation] = useLocation();
  const startPath = useRef(location);
  const startHandled = useRef(false);
  const roles = isLoading ? null : isAuthenticated ? ((user as any)?.roles ?? []) : [];
  const { mode } = useAppMode(roles, user as any);
  if (location !== startPath.current) startHandled.current = true;
  const target =
    !startHandled.current && !isLoading && isAuthenticated && Array.isArray(roles)
      ? appStartRedirect(location, mode, typeof nativeApp()?.setTabBar === "function")
      : null;
  useEffect(() => {
    if (isLoading) return;
    startHandled.current = true;
    if (target) setLocation(target, { replace: true });
  }, [target, isLoading, setLocation]);
  return null;
}

function App() {
  return (
    <ErrorBoundary onError={(error, errorInfo) => {
      console.error('App Error Boundary caught:', error, errorInfo);
    }}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <TooltipProvider>
            <Toaster />
            <AppPushTokenSync />
            <AppModeSync />
            <Router />
            <PersistentChatDrawer />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
