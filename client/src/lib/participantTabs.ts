/**
 * The participant tabs (Tim, 11 Dec; boards T1 and T2): Swipe, Events, Plan,
 * Groups, Rewards. Swipe is first: the app opens on it. Same routes as
 * "tabBar" in public/app-config.json, which the app draws as its tab bar;
 * the site shows them in its top bar and its phone menu.
 */
export const PARTICIPANT_TABS = [
  { id: "swipe", label: "Swipe", href: "/" },
  { id: "events", label: "Events", href: "/experiences" },
  { id: "plan", label: "Plan", href: "/plan" },
  { id: "groups", label: "Groups", href: "/community" },
  { id: "rewards", label: "Rewards", href: "/promoter" },
] as const;
