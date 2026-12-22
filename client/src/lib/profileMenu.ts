import {
  Briefcase,
  CalendarDays,
  GraduationCap,
  Handshake,
  LayoutDashboard,
  MessageCircle,
  Plus,
  Shield,
  TrendingUp,
  User,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { canHostEvents, isPartnerRole } from "@shared/partnerAccess";
import { roleName } from "@/lib/appMode";

/**
 * The profile menu (board U2b, "Profile menu: one menu for everyone").
 *
 * The avatar dropdown on a laptop and the menu behind the hamburger on a phone
 * used to be two hand-kept lists that drifted apart: the phone had no Admin
 * Dashboard at all, and a participant was offered the Collab board. Both now
 * render this one list, so they show the same options for the same account.
 *
 * Groups, in the design's order: for everyone; your role (only when the
 * account hosts events); then account and help. Log out is drawn by the menu.
 */
export type ProfileMenuItem = {
  key: string;
  label: string;
  description?: string;
  href: string;
  icon: LucideIcon;
  badge?: number;
};

export type ProfileMenu = {
  /** The role in use: "Participant", "Organiser", "Venue", "Promoter"… shown under the name. */
  roleLabel: string;
  everyone: ProfileMenuItem[];
  role: ProfileMenuItem[];
  account: ProfileMenuItem[];
};

const ROLE_DASHBOARD: Record<string, string> = {
  creator: "/creator-dashboard",
  // /venue, not /venue-dashboard: the short landing that carries an account
  // with no listing yet into "What kind of space are you listing?".
  venue_provider: "/venue",
  service_provider: "/service-provider-dashboard",
  promoter: "/promoter",
  admin: "/admin",
};

/** What each role's dashboard holds, in its own words: a provider has no events or orders. */
const ROLE_DASHBOARD_DESCRIPTION: Record<string, string> = {
  creator: "Events, orders and money",
  venue_provider: "Schedule, sales and payouts",
  service_provider: "Your services and bookings",
  admin: "Events, people and payouts",
};

/** Where the Tutorials item goes: partners read the partner guide. */
export function tutorialsHrefForRole(role: string | null | undefined): string {
  return isPartnerRole(role) ? "/tutorials/partners" : "/how-it-works";
}

export function buildProfileMenu(input: {
  role?: string | null;
  isAdmin?: boolean;
  /** Holds a partner deal on someone's event (any role can). */
  hasPartnerHome?: boolean;
  partnerPending?: number;
  unreadMessages?: number;
  /** The cities a growth manager sets partners up in (point 123). */
  growthCities?: readonly string[] | null;
}): ProfileMenu {
  const role = String(input.role ?? "participant") || "participant";
  const isAdmin = !!input.isAdmin;
  const hosts = canHostEvents({ role, isAdmin });

  const everyone: ProfileMenuItem[] = [
    { key: "plans", label: "My plans", description: "Tickets, my ideas, ideas I'm in", href: "/plan", icon: CalendarDays },
    { key: "promote", label: "Promote", description: "Events you can promote and what you get", href: "/promoter", icon: TrendingUp },
    {
      key: "community",
      label: "Community",
      description: "Your communities and chats",
      href: role === "creator" ? "/creator-dashboard?tab=community" : "/community-hub?tab=groups",
      icon: Users,
    },
    { key: "messages", label: "Messages", href: "/messages", icon: MessageCircle, badge: input.unreadMessages || undefined },
  ];
  if (input.hasPartnerHome) {
    everyone.push({
      key: "partner-home",
      label: "Partner Home",
      description: "Events you are a partner on",
      href: "/partner",
      icon: Handshake,
      badge: input.partnerPending || undefined,
    });
  }

  const roleItems: ProfileMenuItem[] = [];
  // Someone's job on Great, whatever role the account has.
  if (input.growthCities?.length) {
    roleItems.push({ key: "growth", label: "Set up partners", description: `Venues, communities and promoters in ${input.growthCities.join(" and ")}`, href: "/growth", icon: UserPlus });
  }
  if (hosts) {
    const dashboardHref = ROLE_DASHBOARD[role];
    if (dashboardHref && dashboardHref !== "/promoter") {
      roleItems.push({
        key: "dashboard",
        label: role === "admin" ? "Admin dashboard" : "Dashboard",
        description: ROLE_DASHBOARD_DESCRIPTION[role] ?? "Events, orders and money",
        href: dashboardHref,
        icon: role === "admin" ? Shield : LayoutDashboard,
      });
    }
    // The bootstrap admin can carry another role; the admin tools stay one tap away.
    if (isAdmin && role !== "admin") {
      roleItems.push({ key: "admin", label: "Admin dashboard", href: "/admin", icon: Shield });
    }
    if (isPartnerRole(role) || isAdmin) {
      // One Deals page for every role (point 91, board U2b).
      roleItems.push({ key: "deals", label: "Deals", description: "Chats, offers and agreements in one list", href: "/deals", icon: Briefcase });
    }
    roleItems.push(
      // Match (Tim, 14 Dec: "Collab board" is called Match everywhere a user
      // sees it): venues, partners and ideas from other partners, the B2B tab.
      { key: "collab", label: "Match", description: "Venues, partners and ideas looking for a match", href: "/match", icon: Handshake },
      { key: "create", label: "Create an event", description: "Idea flow or builder", href: "/create-experience", icon: Plus },
    );
  }

  const account: ProfileMenuItem[] = [
    { key: "account", label: "My account", href: "/profile", icon: User },
    { key: "tutorials", label: "Tutorials", href: tutorialsHrefForRole(role), icon: GraduationCap },
  ];

  return {
    // The same words as the switch (Tim, 14 Dec): the role in use.
    roleLabel: isAdmin && role !== "admin" ? `${roleName(role)} · Admin` : roleName(role),
    everyone,
    role: roleItems,
    account,
  };
}
