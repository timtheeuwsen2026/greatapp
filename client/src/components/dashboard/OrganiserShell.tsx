import type { ReactNode } from "react";
import { useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  CalendarDays,
  Handshake,
  LayoutDashboard,
  Lightbulb,
  Megaphone,
  Settings,
  ShoppingBag,
  Users,
  Wallet,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { RoleShell, type ShellMenuItem } from "./RoleShell";

const DASHBOARD = "/creator-dashboard";

/** Tabs of the dashboard that live under Match (formerly Collab board, point 91). */
export const ORGANISER_COLLAB_TABS = ["my-postings", "flash-deals"];
/** Tabs of the dashboard that live under Promote (point 91). */
export const ORGANISER_PROMOTE_TABS = ["promotion-deals", "role-applications", "fulfillment"];
/** Old Deals tabs: Offers and Active Deals are phases on the Deals page now. */
export const ORGANISER_OLD_DEALS_TABS = ["deals", "partners", "venue-offers", "active-deals"];

/**
 * The organiser's menu (Tim, point 60, 27 Nov point 5 and point 91; boards
 * D1 to D5 and D3): one white panel on the left, the same on every page of
 * the organiser area. Deals is the one Deals page (/deals), next to Match
 * (the swipe stack). My open postings and Flash deals sit under Match; Promotion
 * deals, Role applications and Rewards to hand out under Promote.
 */
export const ORGANISER_MENU: ShellMenuItem[] = [
  { label: "Overview", href: DASHBOARD, icon: LayoutDashboard, match: [{ path: DASHBOARD, tabs: ["overview", "setup"] }] },
  {
    label: "My events", href: `${DASHBOARD}?tab=experiences`, icon: CalendarDays,
    match: [{ path: DASHBOARD, tabs: ["experiences", "venues", "pricing", "pending"] }, { path: "/dashboard/events", prefix: true }],
  },
  // Orders straight from the menu as well (Tim, 29 Nov): every event, then its Orders.
  { label: "Orders", href: "/dashboard/orders", icon: ShoppingBag, match: [{ path: "/dashboard/orders" }] },
  { label: "Money", href: `${DASHBOARD}?tab=earnings`, icon: Wallet, match: [{ path: DASHBOARD, tabs: ["earnings"] }] },
  { label: "Deals", href: "/deals", icon: Handshake, badge: "deals", match: [{ path: "/deals", prefix: true }] },
  {
    label: "Match", href: "/match", icon: Lightbulb,
    match: [{ path: DASHBOARD, tabs: ORGANISER_COLLAB_TABS }, { path: "/match" }, { path: "/collab-opportunities" }],
    // Postings and flash deals keep their row on their own tabs; the Match
    // page itself has no chips (Tim, 14 Dec).
    subsOn: [{ path: DASHBOARD, tabs: ORGANISER_COLLAB_TABS }],
    subs: [
      { label: "Match", href: "/match", match: { path: "/match" } },
      { label: "My open postings", href: `${DASHBOARD}?tab=my-postings`, match: { path: DASHBOARD, tabs: ["my-postings"] } },
      { label: "Flash deals", href: `${DASHBOARD}?tab=flash-deals`, match: { path: DASHBOARD, tabs: ["flash-deals"] } },
    ],
  },
  // Between Deals and Community in every dashboard (66.23c).
  {
    label: "Promote", href: "/dashboard/promote", icon: Megaphone,
    match: [{ path: "/dashboard/promote" }, { path: DASHBOARD, tabs: ORGANISER_PROMOTE_TABS }],
    subs: [
      { label: "Promote", href: "/dashboard/promote", match: { path: "/dashboard/promote" } },
      { label: "Promotion deals", href: `${DASHBOARD}?tab=promotion-deals`, match: { path: DASHBOARD, tabs: ["promotion-deals"] } },
      { label: "Role applications", href: `${DASHBOARD}?tab=role-applications`, match: { path: DASHBOARD, tabs: ["role-applications"] } },
      { label: "Rewards to hand out", href: `${DASHBOARD}?tab=fulfillment`, match: { path: DASHBOARD, tabs: ["fulfillment"] } },
    ],
  },
  { label: "Community", href: `${DASHBOARD}?tab=community`, icon: Users, match: [{ path: DASHBOARD, tabs: ["community"] }] },
  { label: "Analytics", href: `${DASHBOARD}?tab=analytics`, icon: BarChart3, match: [{ path: DASHBOARD, tabs: ["analytics"] }] },
  { label: "Settings", href: "/dashboard/settings", icon: Settings, match: [{ path: "/dashboard/settings" }] },
];

export function OrganiserShell({ children, phoneMenu = true }: { children: ReactNode; phoneMenu?: boolean }) {
  const search = useSearch();
  const { isAuthenticated } = useAuth();
  // "As partner" appears only for an account with bookings through its link
  // (66.23e: the block only shows when the account has a partner deal).
  const { data: partnerOrders } = useQuery<{ events: unknown[] }>({
    queryKey: ["/api/partner/orders"],
    enabled: isAuthenticated,
    retry: false,
  });
  const menu = (partnerOrders?.events?.length ?? 0) > 0
    ? ORGANISER_MENU.flatMap((item) => item.label === "Money"
      ? [item, { label: "As partner", href: "/dashboard/as-partner", icon: Wallet, match: [{ path: "/dashboard/as-partner" }], sub: true } as ShellMenuItem]
      : [item])
    : ORGANISER_MENU;
  const tab = new URLSearchParams(search).get("tab") || "overview";

  return (
    <RoleShell menu={menu} roleLabel="Organiser" testId="organiser-menu" tab={tab} phoneMenu={phoneMenu}>
      {children}
    </RoleShell>
  );
}
