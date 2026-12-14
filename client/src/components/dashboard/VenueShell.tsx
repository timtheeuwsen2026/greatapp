import type { ReactNode } from "react";
import { useSearch } from "wouter";
import {
  BarChart3,
  Building2,
  CalendarDays,
  Handshake,
  LayoutDashboard,
  Lightbulb,
  Megaphone,
  ShoppingBag,
  Wallet,
} from "lucide-react";
import { RoleShell, type ShellMenuItem } from "./RoleShell";

export const VENUE_DASHBOARD_PATH = "/venue-dashboard";

/** The venue's tabs under Match (formerly Collab board), in the order the row shows them (point 91). */
export const VENUE_COLLAB_TABS = ["my-postings", "open-events", "flash-deals"];
/** @deprecated The Deals filters became the Collab board row (point 91). */
export const VENUE_DEALS_FILTERS = VENUE_COLLAB_TABS;

/** Offers and Active Deals are phases on the one Deals page now: their tab is "deals". */
export const VENUE_DEALS_TAB = "deals";

const VENUE_SECTIONS = ["overview", "venues", "schedule", "sales", "money", "promote", "analytics"];

/**
 * The venue section a ?tab= value opens. Older links keep working: mails,
 * notices and Stripe still send ?tab=payouts, ?tab=bookings, ?tab=offers and
 * ?tab=open-events, and the old Partners group was ?tab=partners. Offers,
 * Active deals and Deals answer "deals": the dashboard sends those to /deals.
 */
export function resolveVenueTab(search: string): string {
  const params = new URLSearchParams(search);
  const requested = params.get("tab");
  if (!requested) return "overview";
  if (requested === "deals" || requested === "partners") {
    const sub = params.get("sub") || "";
    return VENUE_COLLAB_TABS.includes(sub) ? sub : VENUE_DEALS_TAB;
  }
  if (requested === "offers" || requested === "active-deals") return VENUE_DEALS_TAB;
  if (requested === "bookings" || requested === "orders") return "sales";
  if (requested === "payouts" || requested === "earnings") return "money";
  // Availability became Schedule (board D7, point 78).
  if (requested === "availability" || requested === "slots") return "schedule";
  if (VENUE_SECTIONS.includes(requested) || VENUE_COLLAB_TABS.includes(requested)) return requested;
  return "overview";
}

/**
 * Offers that wait for the venue's answer. An offer the venue already
 * countered waits on the organiser, so it is not counted (Tim, 27 Nov, point 6).
 */
export function countVenueOffersWaiting(pendingOffers: unknown): number {
  if (!Array.isArray(pendingOffers)) return 0;
  return pendingOffers.filter((offer: any) => String(offer?.contract?.status ?? "pending") === "pending").length;
}

const tabHref = (tab: string) => (tab === "overview" ? VENUE_DASHBOARD_PATH : `${VENUE_DASHBOARD_PATH}?tab=${tab}`);
const tabMatch = (...tabs: string[]) => [{ path: VENUE_DASHBOARD_PATH, tabs }];

/**
 * The venue's menu (Tim, 29 Nov and point 91, board D3): Overview, My venues,
 * Schedule, Sales, Money, Deals, Match, Promote, Analytics. Deals is the
 * one Deals page (/deals); My open postings, Open events and Flash deals are
 * under Match (the swipe stack, Tim 14 Dec; it was called Collab board).
 */
export const VENUE_MENU: ShellMenuItem[] = [
  { label: "Overview", href: tabHref("overview"), icon: LayoutDashboard, match: tabMatch("overview") },
  { label: "My venues", href: tabHref("venues"), icon: Building2, match: tabMatch("venues") },
  { label: "Schedule", href: tabHref("schedule"), icon: CalendarDays, match: tabMatch("schedule") },
  {
    label: "Sales", href: tabHref("sales"), icon: ShoppingBag,
    match: [...tabMatch("sales"), { path: `${VENUE_DASHBOARD_PATH}/orders`, prefix: true }],
  },
  { label: "Money", href: tabHref("money"), icon: Wallet, match: tabMatch("money") },
  { label: "Deals", href: "/deals", icon: Handshake, badge: "deals", match: [{ path: "/deals", prefix: true }] },
  {
    label: "Match", href: "/match", icon: Lightbulb,
    match: [...tabMatch(...VENUE_COLLAB_TABS), { path: "/match" }, { path: "/collab-opportunities" }],
    // Postings, open events and flash deals keep their row on their own tabs;
    // the Match page itself has no chips (Tim, 14 Dec).
    subsOn: tabMatch(...VENUE_COLLAB_TABS),
    subs: [
      { label: "Match", href: "/match", match: { path: "/match" } },
      { label: "My open postings", href: tabHref("my-postings"), match: { path: VENUE_DASHBOARD_PATH, tabs: ["my-postings"] } },
      { label: "Open events", href: tabHref("open-events"), match: { path: VENUE_DASHBOARD_PATH, tabs: ["open-events"] } },
      { label: "Flash deals", href: tabHref("flash-deals"), match: { path: VENUE_DASHBOARD_PATH, tabs: ["flash-deals"] } },
    ],
  },
  { label: "Promote", href: tabHref("promote"), icon: Megaphone, match: tabMatch("promote") },
  { label: "Analytics", href: tabHref("analytics"), icon: BarChart3, match: tabMatch("analytics") },
];

export function VenueShell({ children, phoneMenu = true }: { children: ReactNode; phoneMenu?: boolean }) {
  const search = useSearch();
  return (
    <RoleShell menu={VENUE_MENU} roleLabel="Venue" testId="venue-menu" tab={resolveVenueTab(search)} phoneMenu={phoneMenu}>
      {children}
    </RoleShell>
  );
}
