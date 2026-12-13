import type { ReactNode } from "react";
import { Handshake, LayoutDashboard, Lightbulb, Megaphone, Wallet } from "lucide-react";
import { RoleShell, type ShellMenuItem } from "./RoleShell";

/**
 * The promoter's light menu (point 91, board D3, marked as a proposal):
 * Overview, Deals, Collab board, Promote, Money. A promoter has no dashboard
 * of its own yet, so the items open the pages that already exist: the
 * promoter page, the Deals page, the Collab board, the events to promote,
 * and the earnings on the promoter page.
 */
export const PROMOTER_MENU: ShellMenuItem[] = [
  { label: "Overview", href: "/promoter", icon: LayoutDashboard, match: [{ path: "/promoter" }] },
  { label: "Deals", href: "/deals", icon: Handshake, badge: "deals", match: [{ path: "/deals", prefix: true }] },
  { label: "Collab board", href: "/collab-opportunities", icon: Lightbulb, match: [{ path: "/collab-opportunities" }] },
  { label: "Promote", href: "/promoter/experience-pool", icon: Megaphone, match: [{ path: "/promoter/experience-pool" }] },
  { label: "Money", href: "/promoter#money", icon: Wallet, match: [] },
];

export function PromoterShell({ children, phoneMenu = true }: { children: ReactNode; phoneMenu?: boolean }) {
  return (
    <RoleShell menu={PROMOTER_MENU} roleLabel="Promoter" testId="promoter-menu" tab="" phoneMenu={phoneMenu}>
      {children}
    </RoleShell>
  );
}
