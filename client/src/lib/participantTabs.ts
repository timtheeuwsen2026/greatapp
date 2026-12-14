/**
 * The participant tabs (Tim, 11 Dec; boards T1 and T2): Swipe, Events, Plan,
 * Groups, Rewards. Swipe is first, at /swipe; the homepage at "/" is the
 * logo, not a tab (Tim, 14 Dec). Same routes as
 * "tabBar" in public/app-config.json, which the app draws as its tab bar;
 * the site shows them in its top bar and its phone menu.
 */
export const PARTICIPANT_TABS = [
  { id: "swipe", label: "Swipe", href: "/swipe" },
  { id: "events", label: "Events", href: "/experiences" },
  { id: "plan", label: "Plan", href: "/plan" },
  { id: "groups", label: "Groups", href: "/community" },
  { id: "rewards", label: "Rewards", href: "/promoter" },
] as const;
