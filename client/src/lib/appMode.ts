import { useCallback, useEffect, useState } from "react";
import { hasBusinessRole } from "@shared/accountRoles";
import { nativeApp } from "@/lib/nativeApp";

/**
 * Which of the two tab bars the account is using (Tim, points 79 and 79a;
 * boards U2b and T1). One app and one account:
 *
 *   participant  Home, Events, Plan, Groups, Rewards
 *   b2b          Home, Match, Plan, Deals, Promote
 *
 * The switch sits at the top of the profile menu and only shows when the
 * account has a business role (`roles` from /api/auth/user). It is a setting
 * of this device, not of the account: switching never changes the account's
 * role or what it may do.
 *
 * The native shell draws the tab bar. Each time the mode is set (and once on
 * every page load) the site tells the shell with `AppForge.setTabBar(mode)`,
 * when the shell has it, and with a "great:app-mode" window event. The shell
 * can also read the last mode from localStorage under APP_MODE_KEY. Both tab
 * bars are in /app-config.json ("tabBar" and "b2bTabBar").
 */
export type AppMode = "participant" | "b2b";

export const APP_MODE_KEY = "great.appMode";
export const APP_MODE_EVENT = "great:app-mode";

/** Where each tab bar starts: its Home tab. */
export const APP_MODE_HOME: Record<AppMode, string> = {
  participant: "/",
  b2b: "/business",
};

/** The B2B tabs, in the order of board T1. Same routes as "b2bTabBar" in app-config.json. */
export const B2B_TABS = [
  { id: "home", label: "Home", href: "/business" },
  { id: "match", label: "Match", href: "/match" },
  { id: "plan", label: "Plan", href: "/business/plan" },
  { id: "deals", label: "Deals", href: "/deal-rooms" },
  { id: "promote", label: "Promote", href: "/promoter" },
] as const;

function readStoredMode(): AppMode {
  if (typeof window === "undefined") return "participant";
  try {
    return window.localStorage.getItem(APP_MODE_KEY) === "b2b" ? "b2b" : "participant";
  } catch {
    return "participant";
  }
}

/**
 * The mode to use: the stored one, but never B2B for an account without a
 * business role (a participant who signs in on a phone a venue used before).
 */
export function effectiveAppMode(stored: AppMode, roles: readonly string[] | null | undefined): AppMode {
  return stored === "b2b" && hasBusinessRole(roles ?? []) ? "b2b" : "participant";
}

/** Tells the native shell which tab bar to show. A no-op in a browser. */
export function tellShellAppMode(mode: AppMode): void {
  if (typeof window === "undefined") return;
  try {
    nativeApp()?.setTabBar?.(mode);
  } catch (error) {
    console.warn("The app could not switch its tab bar:", error);
  }
  window.dispatchEvent(new CustomEvent(APP_MODE_EVENT, { detail: { mode } }));
}

/** Remembers the mode on this device. useAppMode tells the shell once it changes. */
export function storeAppMode(mode: AppMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APP_MODE_KEY, mode);
  } catch {
    // Private mode: the switch still works for this page.
  }
}

/**
 * The mode for this account on this device, and a setter. `canSwitch` is
 * false for an account with only the participant role: then the switch is
 * hidden and the mode is always participant.
 */
export function useAppMode(roles: readonly string[] | null | undefined) {
  const [stored, setStored] = useState<AppMode>(readStoredMode);
  const canSwitch = hasBusinessRole(roles ?? []);
  const mode = effectiveAppMode(stored, roles);

  useEffect(() => {
    const update = (event: Event) => {
      const next = (event as CustomEvent<{ mode?: AppMode }>).detail?.mode;
      setStored(next === "b2b" ? "b2b" : "participant");
    };
    window.addEventListener(APP_MODE_EVENT, update);
    return () => window.removeEventListener(APP_MODE_EVENT, update);
  }, []);

  // Once the roles are known, keep the shell's tab bar in step with the page.
  const rolesKnown = Array.isArray(roles);
  useEffect(() => {
    if (rolesKnown) tellShellAppMode(mode);
  }, [mode, rolesKnown]);

  const setMode = useCallback((next: AppMode) => {
    setStored(next);
    storeAppMode(next);
  }, []);

  return { mode, setMode, canSwitch };
}

/**
 * The word on the B2B side of the switch. Tim's board says "As organiser";
 * an account that is only a venue, a promoter or a brand reads its own role,
 * so a venue does not think the switch is for someone else.
 */
export function b2bSwitchLabel(roles: readonly string[] | null | undefined): string {
  const business = (roles ?? []).filter((role) => role !== "participant" && role !== "admin");
  if (business.includes("creator") || business.length !== 1) return "As organiser";
  switch (business[0]) {
    case "venue_provider":
      return "As venue";
    case "promoter":
      return "As promoter";
    case "sponsor":
      return "As brand";
    case "service_provider":
      return "As provider";
    default:
      return "As organiser";
  }
}
