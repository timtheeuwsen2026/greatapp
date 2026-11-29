import type { ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  Building2,
  CalendarDays,
  Handshake,
  LayoutDashboard,
  Megaphone,
  ShoppingBag,
  Wallet,
} from "lucide-react";
import Navigation from "@/components/navigation";
import { useAuth } from "@/hooks/useAuth";

export const VENUE_DASHBOARD_PATH = "/venue-dashboard";

/** The filters inside Deals, in the order the page shows them. */
export const VENUE_DEALS_FILTERS = ["my-postings", "offers", "active-deals", "open-events", "flash-deals"];

const VENUE_SECTIONS = ["overview", "venues", "sales", "money", "promote", "availability", "analytics"];

/**
 * The venue section a ?tab= value opens. Older links keep working: mails,
 * notices and Stripe still send ?tab=payouts, ?tab=bookings, ?tab=offers and
 * ?tab=open-events, and the old Partners group was ?tab=partners.
 */
export function resolveVenueTab(search: string): string {
  const params = new URLSearchParams(search);
  const requested = params.get("tab");
  if (!requested) return "overview";
  if (requested === "deals" || requested === "partners") {
    const sub = params.get("sub") || "";
    return VENUE_DEALS_FILTERS.includes(sub) ? sub : "offers";
  }
  if (requested === "bookings" || requested === "orders") return "sales";
  if (requested === "payouts" || requested === "earnings") return "money";
  if (VENUE_SECTIONS.includes(requested) || VENUE_DEALS_FILTERS.includes(requested)) return requested;
  return "overview";
}

/**
 * Offers that wait for the venue's answer: the count next to Deals. An offer
 * the venue already countered waits on the organiser, so it is not counted
 * (Tim, 27 Nov, point 6).
 */
export function countVenueOffersWaiting(pendingOffers: unknown): number {
  if (!Array.isArray(pendingOffers)) return 0;
  return pendingOffers.filter((offer: any) => String(offer?.contract?.status ?? "pending") === "pending").length;
}

type MenuItem = {
  label: string;
  href: string;
  icon: typeof CalendarDays;
  /** The ?tab= values of /venue-dashboard that belong to this item. */
  tabs: string[];
  /** Other paths that belong to this item (an event's order sheet belongs to Sales). */
  alsoPaths?: string[];
  badge?: "deals";
};

const tabHref = (tab: string) => (tab === "overview" ? VENUE_DASHBOARD_PATH : `${VENUE_DASHBOARD_PATH}?tab=${tab}`);

/**
 * The venue's menu (Tim, 29 Nov): the same left panel as the organiser, with
 * the design's eight items. Every item is a section of /venue-dashboard.
 */
export const VENUE_MENU: MenuItem[] = [
  { label: "Overview", href: tabHref("overview"), icon: LayoutDashboard, tabs: ["overview"] },
  { label: "My venues", href: tabHref("venues"), icon: Building2, tabs: ["venues"] },
  { label: "Sales", href: tabHref("sales"), icon: ShoppingBag, tabs: ["sales"], alsoPaths: [`${VENUE_DASHBOARD_PATH}/orders`] },
  { label: "Money", href: tabHref("money"), icon: Wallet, tabs: ["money"] },
  { label: "Deals", href: `${VENUE_DASHBOARD_PATH}?tab=deals`, icon: Handshake, tabs: VENUE_DEALS_FILTERS, badge: "deals" },
  { label: "Promote", href: tabHref("promote"), icon: Megaphone, tabs: ["promote"] },
  { label: "Availability", href: tabHref("availability"), icon: CalendarDays, tabs: ["availability"] },
  { label: "Analytics", href: tabHref("analytics"), icon: BarChart3, tabs: ["analytics"] },
];

export function VenueShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const search = useSearch();
  const { user, isAuthenticated } = useAuth();
  // Shares its cache with the dashboard's own offers list.
  const { data: pendingOffers = [] } = useQuery<any[]>({
    queryKey: ["/api/venue/pending-offers"],
    enabled: isAuthenticated,
    retry: false,
  });
  const dealsWaiting = countVenueOffersWaiting(pendingOffers);
  const tab = resolveVenueTab(search);
  const isActive = (item: MenuItem) => {
    if (item.alsoPaths?.some((path) => location.startsWith(path))) return true;
    if (location !== VENUE_DASHBOARD_PATH) return false;
    return item.tabs.includes(tab);
  };
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.email || "";

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <Navigation />
      <div className="mx-auto flex max-w-7xl flex-col lg:flex-row">
        {/* Left panel on a laptop; a row you can swipe on a phone. */}
        <nav
          aria-label="Dashboard"
          className="border-b bg-white px-4 py-3 dark:bg-gray-900 lg:min-h-[calc(100vh-4rem)] lg:w-60 lg:shrink-0 lg:border-b-0 lg:border-r lg:px-3 lg:py-5"
          data-testid="venue-menu"
        >
          {name && (
            <div className="mb-4 hidden items-center gap-2 border-b px-2 pb-4 lg:flex">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">
                {name.charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{name}</p>
                <p className="text-xs text-gray-500">Venue</p>
              </div>
            </div>
          )}
          <ul className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 [&::-webkit-scrollbar]:hidden">
            {VENUE_MENU.map((item) => {
              const Icon = item.icon;
              const active = isActive(item);
              const count = item.badge === "deals" ? dealsWaiting : 0;
              return (
                <li key={item.label} className="shrink-0">
                  <Link
                    href={item.href}
                    className={`flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      active
                        ? "bg-primary/10 text-primary"
                        : "text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                    }`}
                    aria-current={active ? "page" : undefined}
                    data-testid={`venue-menu-${item.label.toLowerCase().replace(/\s+/g, "-")}`}
                  >
                    <Icon className={`h-4 w-4 ${active ? "text-primary" : "text-gray-400"}`} />
                    <span className="flex-1">{item.label}</span>
                    {count > 0 && (
                      <span className="ml-1 rounded-full bg-red-500 px-1.5 text-xs font-bold text-white" data-testid="venue-menu-deals-count">
                        {count}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="min-w-0 flex-1 px-4 py-5 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
