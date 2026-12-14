import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { nativeApp } from "@/lib/nativeApp";

/**
 * Which role the account is using the app as (Tim, points 79 and 91; boards
 * U2b and T1). One app, one account. Everyone is a participant; a business
 * role comes on top, and the switch at the top of the profile menu offers
 * one option per role the account really has ("roles" from /api/auth/user):
 *
 *   As participant   Swipe, Events, Plan, Groups, Rewards   tab set "participant"
 *   As organiser     Home, Match, Plan, Deals, Promote      tab set "b2b"
 *   As venue         Home, Match, Plan, Deals, Promote      tab set "b2b"
 *   As promoter      Promote, Deals, Plan                   tab set "promoter"
 *   As brand, As provider                                   tab set "b2b"
 *
 * The app opens in the mode used last on this device. With nothing stored
 * (the first login) it opens in the role the account signed up with.
 * Switching never changes what the account may do.
 *
 * The native shell draws the tab bar from /app-config.json ("tabBar",
 * "b2bTabBar", "promoterTabBar"). On every page load, and each time the mode
 * changes, the site calls `AppForge.setTabBar(tabSet)`, keeps the tab set in
 * localStorage under APP_MODE_KEY, and fires a "great:app-mode" event with
 * { mode: tabSet, role }. A shell that does not list "promoter" in
 * `AppForge.tabBarModes()` gets "b2b" instead, so older builds keep working.
 */

export type BusinessRole = "creator" | "venue_provider" | "promoter" | "sponsor" | "service_provider" | "admin";
export type AppMode = "participant" | BusinessRole;
export type TabSet = "participant" | "b2b" | "promoter";

/** The tab set the shell shows. Same key and meaning as before point 91. */
export const APP_MODE_KEY = "great.appMode";
/** The role the app is used as on this device ("participant", "venue_provider"…). */
export const APP_ROLE_KEY = "great.appRole";
export const APP_MODE_EVENT = "great:app-mode";

/** The order of the switch: the board's "As organiser" first. */
const SWITCH_ORDER: BusinessRole[] = ["creator", "venue_provider", "promoter", "sponsor", "service_provider"];

const MODE_LABEL: Record<AppMode, string> = {
  participant: "As participant",
  creator: "As organiser",
  venue_provider: "As venue",
  promoter: "As promoter",
  sponsor: "As brand",
  service_provider: "As provider",
  admin: "As admin",
};

/** "As venue", "As organiser"… the words on the switch. */
export function modeLabel(mode: AppMode): string {
  return MODE_LABEL[mode] ?? "As organiser";
}

/**
 * The business roles the switch offers, one each. Admin only shows on its own
 * when the account has no other business role.
 */
export function switchRoles(roles: readonly string[] | null | undefined): BusinessRole[] {
  const list = roles ?? [];
  const business = SWITCH_ORDER.filter((role) => list.includes(role));
  if (business.length === 0 && list.includes("admin")) return ["admin"];
  return business;
}

export function isBusinessMode(mode: AppMode): boolean {
  return mode !== "participant";
}

export function tabSetFor(mode: AppMode): TabSet {
  if (mode === "participant") return "participant";
  if (mode === "promoter") return "promoter";
  return "b2b";
}

/** Where each tab set starts: its first tab. */
export const APP_MODE_HOME: Record<TabSet, string> = {
  participant: "/swipe",
  b2b: "/business",
  promoter: "/promoter",
};

export function modeHome(mode: AppMode): string {
  return APP_MODE_HOME[tabSetFor(mode)];
}

/** The B2B tabs, in the order of board T1. Same routes as "b2bTabBar" in app-config.json. */
export const B2B_TABS = [
  { id: "home", label: "Home", href: "/business" },
  { id: "match", label: "Match", href: "/match" },
  { id: "plan", label: "Plan", href: "/business/plan" },
  { id: "deals", label: "Deals", href: "/deals" },
  { id: "promote", label: "Promote", href: "/promoter" },
] as const;

/** The promoter's light set (board U2b): Promote, Deals, Plan. Same as "promoterTabBar". */
export const PROMOTER_TABS = [
  { id: "promote", label: "Promote", href: "/promoter" },
  { id: "deals", label: "Deals", href: "/deals" },
  { id: "plan", label: "Plan", href: "/business/plan" },
] as const;

export type ModeTab = { id: string; label: string; href: string };

/** The tabs a business mode shows in the top bar and the phone menu. */
export function tabsForMode(mode: AppMode): readonly ModeTab[] {
  if (mode === "promoter") return PROMOTER_TABS;
  if (mode === "participant") return [];
  return B2B_TABS;
}

/**
 * The mode of a first login: the role the account signed up with when it
 * holds it, else the role on the account, else participant.
 */
export function firstLoginMode(
  roles: readonly string[] | null | undefined,
  signupRole?: string | null,
  accountRole?: string | null,
): AppMode {
  const options = switchRoles(roles);
  for (const candidate of [signupRole, accountRole]) {
    if (candidate && (options as string[]).includes(candidate)) return candidate as BusinessRole;
  }
  return "participant";
}

/**
 * The mode to use: what this device used last, if the account still has
 * that role. "b2b" stored by a build before point 91 means the first
 * business role. Nothing stored: the first-login mode.
 */
export function resolveAppMode(
  stored: { role?: string | null; tabSet?: string | null },
  roles: readonly string[] | null | undefined,
  fallback: AppMode = "participant",
): AppMode {
  const options = switchRoles(roles);
  const role = stored.role ?? null;
  if (role === "participant") return "participant";
  if (role && (options as string[]).includes(role)) return role as BusinessRole;
  if (role) return options.length && fallback !== "participant" ? fallback : "participant";
  if (stored.tabSet === "b2b" || stored.tabSet === "promoter") {
    if (stored.tabSet === "promoter" && options.includes("promoter")) return "promoter";
    if (options.length) return fallback !== "participant" ? fallback : options[0];
    return "participant";
  }
  if (stored.tabSet === "participant") return "participant";
  return fallback;
}

/** Kept for the old call sites: participant unless the account has a business role. */
export function effectiveAppMode(stored: AppMode | "b2b", roles: readonly string[] | null | undefined): AppMode {
  return resolveAppMode(stored === "b2b" ? { tabSet: "b2b" } : { role: stored }, roles);
}

// ── This device's choice, shared by every component that reads it ──────────

type StoredChoice = { role: string | null; tabSet: string | null };
const NOTHING_STORED: StoredChoice = { role: null, tabSet: null };
const serverSnapshot = () => NOTHING_STORED;
const listeners = new Set<() => void>();
let cached: StoredChoice | null = null;

function readStored(): StoredChoice {
  if (cached) return cached;
  if (typeof window === "undefined") return { role: null, tabSet: null };
  try {
    cached = {
      role: window.localStorage.getItem(APP_ROLE_KEY),
      tabSet: window.localStorage.getItem(APP_MODE_KEY),
    };
  } catch {
    cached = { role: null, tabSet: null };
  }
  return cached;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Does the shell know the promoter tab bar? Older builds only know two. */
export function shellTabSet(tabSet: TabSet): "participant" | "b2b" | "promoter" {
  if (tabSet !== "promoter") return tabSet;
  try {
    const modes = nativeApp()?.tabBarModes?.();
    return Array.isArray(modes) && modes.includes("promoter") ? "promoter" : "b2b";
  } catch {
    return "b2b";
  }
}

/** Remembers the mode on this device. */
export function storeAppMode(mode: AppMode): void {
  const tabSet = shellTabSet(tabSetFor(mode));
  cached = { role: mode, tabSet };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(APP_ROLE_KEY, mode);
      window.localStorage.setItem(APP_MODE_KEY, tabSet);
    } catch {
      // Private mode: the switch still works for this page.
    }
  }
  listeners.forEach((listener) => listener());
}

/** Tells the native shell which tab bar to show. A no-op in a browser. */
export function tellShellAppMode(mode: AppMode): void {
  if (typeof window === "undefined") return;
  const tabSet = shellTabSet(tabSetFor(mode));
  try {
    window.localStorage.setItem(APP_MODE_KEY, tabSet);
  } catch {
    // Nothing to keep in private mode.
  }
  try {
    nativeApp()?.setTabBar?.(tabSet);
  } catch (error) {
    console.warn("The app could not switch its tab bar:", error);
  }
  window.dispatchEvent(new CustomEvent(APP_MODE_EVENT, { detail: { mode: tabSet, role: mode } }));
}

type AccountForMode = { roles?: string[] | null; signupRole?: string | null; role?: string | null } | null | undefined;

/**
 * The mode for this account on this device, and a setter. `roles` is null
 * while the account loads. `canSwitch` is false for an account that is only
 * a participant: then the switch is hidden and the mode is participant.
 */
export function useAppMode(roles: readonly string[] | null | undefined, account?: AccountForMode) {
  const stored = useSyncExternalStore(subscribe, readStored, serverSnapshot);
  const options = useMemo(() => switchRoles(roles), [roles]);
  const fallback = firstLoginMode(roles, account?.signupRole, account?.role);
  const mode = resolveAppMode(stored, roles, fallback);
  // Stored here; useAppModeShellSync (App.tsx) tells the shell once it changes.
  const setMode = useCallback((next: AppMode) => storeAppMode(next), []);
  return {
    mode,
    setMode,
    canSwitch: options.length > 0,
    /** "participant" first, then one per business role. */
    options: ["participant", ...options] as AppMode[],
    tabSet: tabSetFor(mode),
  };
}

/**
 * Keeps the native tab bar in step with the page on every load, on every
 * page (some pages have no top bar), and stores the first-login mode so the
 * next start opens in it. Mounted once, in App.
 */
export function useAppModeShellSync(account: AccountForMode, isLoading: boolean, isAuthenticated: boolean) {
  const roles = isLoading ? null : isAuthenticated ? (account?.roles ?? []) : [];
  const { mode } = useAppMode(roles, account);
  const rolesKnown = Array.isArray(roles);
  const nothingStored = readStored().role === null;
  useEffect(() => {
    if (!rolesKnown) return;
    // The first login on this device: keep the mode it opened in.
    if (isAuthenticated && nothingStored) storeAppMode(mode);
    tellShellAppMode(mode);
  }, [mode, rolesKnown, isAuthenticated, nothingStored]);
}

/** Test helper: forget the cached choice after changing localStorage. */
export function resetAppModeCache(): void {
  cached = null;
}

/**
 * The word on the B2B side of the switch before point 91. Kept for callers
 * that need one label: the first business role's own name.
 */
export function b2bSwitchLabel(roles: readonly string[] | null | undefined): string {
  const first = switchRoles(roles)[0];
  return first ? modeLabel(first) : "As organiser";
}
