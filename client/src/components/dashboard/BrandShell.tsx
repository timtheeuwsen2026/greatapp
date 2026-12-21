import type { ReactNode } from "react";
import { Briefcase, CalendarDays, Handshake, LayoutDashboard, Lightbulb, Tag } from "lucide-react";
import { RoleShell, type ShellMenuItem } from "./RoleShell";

/**
 * The brand's menu. A brand is a sponsor profile on top of a participant
 * account: it has no events, orders or money of its own, so the organiser's
 * menu (My events, Orders, Money) only led to pages that refuse it. These
 * items open the pages a brand does use: the business home, the events it is
 * a partner on, Deals, Match and its brand profile.
 */
export const BRAND_MENU: ShellMenuItem[] = [
  { label: "Overview", href: "/business", icon: LayoutDashboard, match: [{ path: "/business" }] },
  { label: "Partner events", href: "/partner", icon: CalendarDays, match: [{ path: "/partner" }] },
  { label: "Deals", href: "/deals", icon: Handshake, badge: "deals", match: [{ path: "/deals", prefix: true }] },
  { label: "Match", href: "/match", icon: Lightbulb, match: [{ path: "/match" }, { path: "/collab-opportunities" }] },
  { label: "Brand profile", href: "/sponsor/profile-setup", icon: Tag, match: [{ path: "/sponsor/profile-setup" }] },
];

/**
 * A service provider's menu, for the same reason: a provider has its own
 * dashboard and the events it is a partner on, not an organiser's events.
 */
export const PROVIDER_MENU: ShellMenuItem[] = [
  { label: "Overview", href: "/business", icon: LayoutDashboard, match: [{ path: "/business" }] },
  { label: "My services", href: "/service-provider-dashboard", icon: Briefcase, match: [{ path: "/service-provider-dashboard" }] },
  { label: "Partner events", href: "/partner", icon: CalendarDays, match: [{ path: "/partner" }] },
  { label: "Deals", href: "/deals", icon: Handshake, badge: "deals", match: [{ path: "/deals", prefix: true }] },
  { label: "Match", href: "/match", icon: Lightbulb, match: [{ path: "/match" }, { path: "/collab-opportunities" }] },
];

export function ProviderShell({ children, phoneMenu = true }: { children: ReactNode; phoneMenu?: boolean }) {
  return (
    <RoleShell menu={PROVIDER_MENU} roleLabel="Provider" testId="provider-menu" tab="" phoneMenu={phoneMenu}>
      {children}
    </RoleShell>
  );
}

export function BrandShell({ children, phoneMenu = true }: { children: ReactNode; phoneMenu?: boolean }) {
  return (
    <RoleShell menu={BRAND_MENU} roleLabel="Brand" testId="brand-menu" tab="" phoneMenu={phoneMenu}>
      {children}
    </RoleShell>
  );
}
