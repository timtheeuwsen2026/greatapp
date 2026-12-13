import { useState } from "react";
import { Link, useLocation } from "wouter";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Handshake, LogOut, Menu, MessageCircle, Plus, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { isAdminUser } from "@/lib/authUtils";
import { useQuery } from "@tanstack/react-query";
import BrandLogo from "@/components/BrandLogo";
import { CityMenu } from "@/components/CityMenu";
import { NoticesBell } from "@/components/NoticesBell";
import { buildProfileMenu, type ProfileMenuItem } from "@/lib/profileMenu";
import { isNativeApp, openInBrowser, useHostToolsInApp } from "@/lib/nativeApp";
import { isBusinessMode, modeHome, tabsForMode, useAppMode, type AppMode } from "@/lib/appMode";
import { AppModeSwitch } from "@/components/AppModeSwitch";

export { tutorialsHrefForRole } from "@/lib/profileMenu";

export default function Navigation() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const { user, isAuthenticated, isLoading } = useAuth();
  const [pathname, navigate] = useLocation();
  // The role the app is used as (points 79 and 91, board U2b): participant,
  // or one of the account's business roles. Signed out counts as a
  // participant. App.tsx tells the app's tab bar on every load.
  const roles: string[] | null = isLoading ? null : isAuthenticated ? ((user as any)?.roles ?? []) : [];
  const { mode, setMode, canSwitch, options: modeOptions } = useAppMode(roles, user as any);
  const businessMode = isBusinessMode(mode);
  const switchMode = (next: AppMode) => {
    setMode(next);
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    navigate(modeHome(next));
  };
  // In a business mode the bar carries that mode's tabs (Home is the logo).
  const modeTabs = tabsForMode(mode);
  const b2bLinks = modeTabs.filter((tab) => tab.id !== "home");
  // In the app the hosting tools are either inside the app or on the website
  // ("hostTools" in client/public/app-config.json). Only in the second case
  // does the menu offer "Host an experience" in the phone's browser.
  const hostToolsInApp = useHostToolsInApp();
  const hostInBrowser = isNativeApp() && !hostToolsInApp;
  const { data: inbox } = useQuery<{ unreadCount: number }>({
    queryKey: ["/api/messages/inbox"], enabled: isAuthenticated, refetchInterval: 15000,
  });
  // Whether to offer Partner Home, and how many invites are waiting. Its own
  // lightweight endpoint: the page's feed resolves an experience and a join
  // count per deal, which is far too much to run on every page render.
  const { data: partnerAccess } = useQuery<{ hasAccess: boolean; pendingCount: number }>({
    queryKey: ["/api/partner-home/access"], enabled: isAuthenticated,
  });

  // "Explore experiences" - scroll on homepage, navigate + scroll flag on other pages
  // The Experiences tab opens the Events page (Tim, 29 Nov), no longer the
  // Events section of the homepage.
  const handleExploreTrips = () => {
    setMobileMenuOpen(false);
    navigate("/experiences");
  };

  // One menu for everyone (board U2b): the avatar dropdown and the phone menu
  // render the same list, so they never drift apart again.
  // The menu follows the mode: in "As venue" the dashboard is the venue's.
  const profileMenu = buildProfileMenu({
    role: businessMode && mode !== "admin" ? mode : user?.role,
    isAdmin: isAdminUser(user),
    hasPartnerHome: !!partnerAccess?.hasAccess,
    partnerPending: partnerAccess?.pendingCount,
    unreadMessages: inbox?.unreadCount,
  });
  const menuGroups: Array<{ key: string; title?: string; items: ProfileMenuItem[] }> = [
    { key: "everyone", title: "For everyone", items: profileMenu.everyone },
    { key: "role", title: "Your role", items: profileMenu.role },
    { key: "account", items: profileMenu.account },
  ].filter((group) => group.items.length > 0);
  const signOut = async () => {
    setMobileMenuOpen(false);
    await supabase.auth.signOut();
    navigate("/");
  };

  return (
    <nav className="bg-white shadow-lg sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between h-16">

          {/* Logo */}
          <div className="flex items-center gap-3">
            <Link href={modeHome(mode)} className="flex items-center space-x-2">
              <BrandLogo className="h-12 w-auto rounded-md" />
              <span className="hidden sm:inline text-xl font-bold text-primary">experiences</span>
            </Link>
            {/* The city the site is showing (66.24), next to the logo on every page. */}
            <CityMenu />
          </div>

          {/* Desktop nav */}
          <div className="hidden lg:flex items-center space-x-6">
            {businessMode ? (
              b2bLinks.map((tab) => (
                <Link
                  key={tab.id}
                  href={tab.href}
                  className={`transition-colors font-medium ${pathname === tab.href || pathname.startsWith(`${tab.href}/`) ? "text-primary" : "text-gray-700 hover:text-primary"}`}
                  data-testid={`nav-b2b-${tab.id}`}
                >
                  {tab.label}
                </Link>
              ))
            ) : (
              <>
                <button
                  onClick={handleExploreTrips}
                  className="text-gray-700 hover:text-primary transition-colors font-medium"
                  data-testid="nav-explore-trips"
                >
                  Explore experiences
                </button>
                <Link href="/community" className="text-gray-700 hover:text-primary transition-colors font-medium">
                  Community
                </Link>
                <Link href="/how-it-works" className="text-gray-700 hover:text-primary transition-colors font-medium">
                  How It Works
                </Link>
              </>
            )}
            {/* In the bar, not only in the profile menu: communities could not
                find where their partner link lives. */}
            {isAuthenticated && partnerAccess?.hasAccess && (
              <Link
                href="/partner"
                className="relative flex items-center gap-1.5 text-gray-700 hover:text-primary transition-colors font-medium"
                data-testid="nav-partner-home"
              >
                <Handshake className="h-4 w-4" />
                Partner Home
                {!!partnerAccess.pendingCount && (
                  <span className="rounded-full bg-amber-100 px-1.5 text-xs font-semibold text-amber-800">
                    {partnerAccess.pendingCount}
                  </span>
                )}
              </Link>
            )}

            {/* One entry point, one flow. "For Creators & Venues" described an
                audience rather than an action. This opens Create experience,
                which starts every event as an idea and hands it to the builder.
                A signed-out visitor is sent to sign in first, because it needs
                an account. */}
            <Button
              variant="outline"
              className="border-primary/30 bg-primary/5 text-primary hover:bg-primary hover:text-white font-semibold px-5 py-2 h-auto"
              onClick={() => {
                if (!isAuthenticated) {
                  window.location.href = "/login?returnTo=/profile-setup";
                  return;
                }
                navigate("/create-experience");
              }}
              data-testid="nav-create-experience"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Create experience
            </Button>

            {/* Auth section */}
            {isLoading ? (
              <div className="flex items-center space-x-3">
                <Skeleton className="h-8 w-8 rounded-full" />
              </div>
            ) : isAuthenticated ? (
              <><NoticesBell /><Link href="/messages" className="relative text-gray-700 hover:text-primary" aria-label="Messages" data-testid="nav-messages"><MessageCircle className="h-6 w-6" />{!!inbox?.unreadCount&&<span className="absolute -right-2 -top-2 min-w-5 rounded-full bg-red-600 px-1 text-center text-xs font-bold text-white">{inbox.unreadCount>99?"99+":inbox.unreadCount}</span>}</Link><DropdownMenu open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Avatar className="cursor-pointer" data-testid="user-avatar">
                    <AvatarImage src={user?.profileImageUrl || ""} />
                    <AvatarFallback>
                      {user?.firstName?.[0] || user?.email?.[0] || "U"}
                    </AvatarFallback>
                  </Avatar>
                </DropdownMenuTrigger>

                {/* Scrolls inside the screen: on a short window the lower
                    items (Log out among them) used to fall off the bottom. */}
                <DropdownMenuContent
                  align="end"
                  className="w-72 max-h-[min(85vh,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
                  data-testid="profile-menu"
                >
                  <DropdownMenuLabel className="font-normal pb-1">
                    <p className="text-sm font-semibold truncate">{user?.firstName || user?.email}</p>
                    <p className="text-xs text-muted-foreground">{profileMenu.roleLabel}</p>
                  </DropdownMenuLabel>
                  {canSwitch && (
                    <div className="px-2 pb-2 pt-1">
                      <AppModeSwitch mode={mode} options={modeOptions} onChange={switchMode} />
                    </div>
                  )}

                  {menuGroups.map((group) => (
                    <div key={group.key}>
                      <DropdownMenuSeparator />
                      {group.title && (
                        <DropdownMenuLabel className="pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {group.title}
                        </DropdownMenuLabel>
                      )}
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        return (
                          <DropdownMenuItem key={item.key} asChild>
                            <Link href={item.href} className="gap-2" data-testid={`menu-${item.key}`}>
                              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                              <span className="min-w-0 flex-1">
                                <span className="block">{item.label}</span>
                                {item.description && (
                                  <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                                )}
                              </span>
                              {!!item.badge && (
                                <span className="ml-auto rounded-full bg-amber-100 px-1.5 text-xs font-semibold text-amber-800">
                                  {item.badge > 99 ? "99+" : item.badge}
                                </span>
                              )}
                            </Link>
                          </DropdownMenuItem>
                        );
                      })}
                    </div>
                  ))}

                  {/* When the iOS/Android app hides the hosting tools ("hostTools":
                      "browser" in app-config.json), this opens Create experience
                      in the phone's browser instead. */}
                  {hostInBrowser && (
                    <DropdownMenuItem className="gap-2" onSelect={() => openInBrowser("/create-experience")} data-testid="menu-host-experience">
                      <Plus className="h-4 w-4 text-muted-foreground" />
                      Host an experience
                    </DropdownMenuItem>
                  )}

                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="gap-2" onClick={signOut} data-testid="menu-logout">
                    <LogOut className="h-4 w-4 text-muted-foreground" />
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu></>
            ) : (
              <div className="flex items-center gap-3">
                <Link href="/login" className="text-gray-700 hover:text-primary transition-colors font-medium">
                  Log in
                </Link>
                <Link href="/login">
                  <Button variant="outline" className="font-semibold">
                    Sign up
                  </Button>
                </Link>
              </div>
            )}
          </div>

          {/* Mobile hamburger */}
          <div className="lg:hidden flex items-center gap-4">
            {isAuthenticated && <NoticesBell />}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="text-gray-700 hover:text-primary transition-colors"
            >
              {mobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu. The bar is sticky, so a menu taller than the phone's
          screen could never be scrolled to its end: everything below the fold
          (the dashboards, the Collab board, Log out) was out of reach. It now
          scrolls inside the space under the bar. */}
      {mobileMenuOpen && (
        <div
          className="lg:hidden max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-t border-gray-100 bg-white"
          data-testid="mobile-menu"
        >
          <div className="px-2 pt-2 pb-6 space-y-1 sm:px-3">
            {isAuthenticated && canSwitch && (
              <div className="px-3 pb-2 pt-1">
                <AppModeSwitch mode={mode} options={modeOptions} onChange={switchMode} />
              </div>
            )}
            {businessMode ? (
              modeTabs.map((tab) => (
                <Link
                  key={tab.id}
                  href={tab.href}
                  className="block px-3 py-2 text-gray-700 hover:text-primary transition-colors font-medium"
                  onClick={() => setMobileMenuOpen(false)}
                  data-testid={`mobile-nav-b2b-${tab.id}`}
                >
                  {tab.label}
                </Link>
              ))
            ) : (
              <>
                <button
                  onClick={handleExploreTrips}
                  className="block w-full text-left px-3 py-2 text-gray-700 hover:text-primary transition-colors font-medium"
                  data-testid="mobile-nav-explore-trips"
                >
                  Explore experiences
                </button>
                <Link
                  href="/community"
                  className="block px-3 py-2 text-gray-700 hover:text-primary transition-colors font-medium"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Community
                </Link>
                <Link
                  href="/how-it-works"
                  className="block px-3 py-2 text-gray-700 hover:text-primary transition-colors font-medium"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  How It Works
                </Link>
              </>
            )}

            <div className="px-3 py-2">
              <Button
                className="w-full bg-primary hover:bg-primary/90 text-white font-semibold"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (!isAuthenticated) {
                    window.location.href = "/login?returnTo=/profile-setup";
                    return;
                  }
                  navigate("/create-experience");
                }}
                data-testid="mobile-nav-create-experience"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Create experience
              </Button>
            </div>

            <div className="border-t border-gray-100 pt-2 mt-2">
              {isLoading ? (
                <div className="space-y-2 px-3 py-2">
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : isAuthenticated ? (
                <>
                  <div className="px-3 py-2">
                    <p className="text-sm font-semibold">{user?.firstName || user?.email}</p>
                    <p className="text-xs text-gray-500">{profileMenu.roleLabel}</p>
                  </div>

                  {menuGroups.map((group) => (
                    <div key={group.key} className="border-t border-gray-100 pt-1 mt-1">
                      {group.title && (
                        <p className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                          {group.title}
                        </p>
                      )}
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        return (
                          <Link
                            key={item.key}
                            href={item.href}
                            className="flex items-center gap-3 px-3 py-2 text-gray-700 hover:text-primary transition-colors"
                            onClick={() => setMobileMenuOpen(false)}
                            data-testid={`mobile-link-${item.key}`}
                          >
                            <Icon className="h-4 w-4 shrink-0 text-gray-400" />
                            <span className="min-w-0 flex-1">
                              <span className="block font-medium">{item.label}</span>
                              {item.description && (
                                <span className="block truncate text-xs text-gray-500">{item.description}</span>
                              )}
                            </span>
                            {!!item.badge && (
                              <span className="rounded-full bg-amber-100 px-2 text-xs font-semibold text-amber-800">
                                {item.badge > 99 ? "99+" : item.badge}
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                  ))}

                  {hostInBrowser && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-left font-medium text-gray-700 transition-colors hover:text-primary"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        openInBrowser("/create-experience");
                      }}
                      data-testid="mobile-link-host-experience"
                    >
                      <Plus className="h-4 w-4 text-gray-400" />
                      Host an experience
                    </button>
                  )}

                  <div className="border-t border-gray-100 pt-2 mt-1">
                    <button
                      onClick={signOut}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-gray-700 hover:text-primary transition-colors font-medium"
                      data-testid="mobile-link-logout"
                    >
                      <LogOut className="h-4 w-4 text-gray-400" />
                      Log out
                    </button>
                  </div>
                </>
              ) : (
                <div className="px-3 py-2 flex flex-col gap-2">
                  <Link
                    href="/login"
                    className="block py-2 text-gray-700 hover:text-primary transition-colors font-medium"
                    onClick={() => setMobileMenuOpen(false)}
                    data-testid="mobile-link-login"
                  >
                    Log in
                  </Link>
                  <Link href="/login" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="outline" className="w-full font-semibold">
                      Sign up
                    </Button>
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </nav>
  );
}
