import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import Navigation from "@/components/navigation";
import { useAuth } from "@/hooks/useAuth";
import type { DealsResponse } from "@shared/dealThreads";
import { InOrganiserShell } from "./shellContext";

/** One page (or one ?tab= of a page) that belongs to a menu item. */
export type ShellMatch = { path: string; tabs?: string[]; prefix?: boolean };

export type ShellSubItem = { label: string; href: string; match: ShellMatch };

export type ShellMenuItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  match: ShellMatch[];
  /** "deals": the threads that need you, next to Deals. */
  badge?: "deals";
  /** Drawn indented under the item before it. */
  sub?: boolean;
  /** A second row of links, shown while this item is open (Match, Promote). */
  subs?: ShellSubItem[];
  /** Show the row only on these pages. Match has no row on its own page (Tim, 14 Dec: no chips). */
  subsOn?: ShellMatch[];
};

function matches(match: ShellMatch, location: string, tab: string): boolean {
  const onPath = match.prefix ? location === match.path || location.startsWith(`${match.path}/`) : location === match.path;
  return onPath && (!match.tabs || match.tabs.includes(tab));
}

/**
 * The left menu of every role (Tim, points 60 and 91; board D3): the same
 * white panel for organiser, venue and promoter, and only the items differ.
 * Deals and Collab board sit next to each other in every menu. On a phone the
 * items wrap into rows, or stay hidden where the app's tab bar already leads
 * there (the Deals page, board B2B3).
 */
export function RoleShell({
  menu,
  roleLabel,
  testId,
  tab,
  phoneMenu = true,
  children,
}: {
  menu: ShellMenuItem[];
  roleLabel: string;
  testId: string;
  /** The ?tab= value the page resolved, for the items that are tabs of one page. */
  tab: string;
  phoneMenu?: boolean;
  children: ReactNode;
}) {
  const [location] = useLocation();
  const { user, isAuthenticated } = useAuth();
  // The same list the Deals page shows: threads that are unread or wait on you.
  const { data: deals } = useQuery<DealsResponse>({
    queryKey: ["/api/deals"],
    enabled: isAuthenticated,
    retry: false,
  });
  const dealsWaiting = typeof deals?.needsYou === "number" ? deals.needsYou : 0;
  const isActive = (item: ShellMenuItem) => item.match.some((match) => matches(match, location, tab));
  const open = menu.find(isActive);
  const showSubs = !!open?.subs && (!open.subsOn || open.subsOn.some((match) => matches(match, location, tab)));
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.email || "";

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <Navigation />
      <div className="mx-auto flex max-w-7xl flex-col lg:flex-row">
        <nav
          aria-label="Dashboard"
          className={`border-b bg-white px-4 py-3 dark:bg-gray-900 lg:block lg:min-h-[calc(100vh-4rem)] lg:w-60 lg:shrink-0 lg:border-b-0 lg:border-r lg:px-3 lg:py-5 ${phoneMenu ? "" : "hidden"}`}
          data-testid={testId}
        >
          {name && (
            <div className="mb-4 hidden items-center gap-2 border-b px-2 pb-4 lg:flex">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">
                {name.charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{name}</p>
                <p className="text-xs text-gray-500">{roleLabel}</p>
              </div>
            </div>
          )}
          <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:flex lg:flex-col lg:gap-1">
            {menu.map((item) => {
              const Icon = item.icon;
              const active = isActive(item);
              const count = item.badge === "deals" ? dealsWaiting : 0;
              return (
                <li key={item.label} className="min-w-0">
                  <Link
                    href={item.href}
                    className={`flex h-full flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-center text-xs font-medium transition-colors lg:h-auto lg:flex-row lg:justify-start lg:gap-2.5 lg:whitespace-nowrap lg:border-0 lg:px-3 lg:py-2 lg:text-left lg:text-sm ${item.sub ? "lg:pl-9 " : ""}${
                      active
                        ? "border-primary/30 bg-primary/10 text-primary"
                        : "border-gray-200 text-gray-700 hover:bg-gray-100 dark:border-gray-800 dark:text-gray-300 dark:hover:bg-gray-800"
                    }`}
                    aria-current={active ? "page" : undefined}
                    data-testid={`${testId}-${item.label.toLowerCase().replace(/\s+/g, "-")}`}
                  >
                    <Icon className={`h-4 w-4 ${active ? "text-primary" : "text-gray-400"}`} />
                    <span className="max-w-full truncate lg:flex-1">{item.label}</span>
                    {count > 0 && (
                      <span className="ml-1 rounded-full bg-blue-600 px-1.5 text-xs font-bold text-white" data-testid={`${testId}-deals-count`}>
                        {count}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="min-w-0 flex-1 px-4 py-5 lg:px-8 lg:py-8">
          {showSubs && open?.subs && (
            <div className="mb-5 flex flex-wrap gap-2 rounded-lg bg-muted/60 p-1" data-testid={`${testId}-subs`}>
              {open.subs.map((sub) => {
                const active = matches(sub.match, location, tab);
                return (
                  <Link
                    key={sub.href}
                    href={sub.href}
                    className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                      active ? "bg-primary text-white" : "text-gray-700 hover:bg-white dark:text-gray-300 dark:hover:bg-gray-900"
                    }`}
                    aria-current={active ? "page" : undefined}
                    data-testid={`${testId}-sub-${sub.label.toLowerCase().replace(/\s+/g, "-")}`}
                  >
                    {sub.label}
                  </Link>
                );
              })}
            </div>
          )}
          <InOrganiserShell.Provider value={true}>{children}</InOrganiserShell.Provider>
        </main>
      </div>
    </div>
  );
}
