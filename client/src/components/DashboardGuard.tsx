import { ReactNode, useEffect } from "react";
import { Link } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, Shield } from "lucide-react";
import { modeHome, roleName, useAppMode } from "@/lib/appMode";

export type UserRole = 'participant' | 'creator' | 'venue_provider' | 'service_provider' | 'admin' | 'promoter';

interface DashboardGuardProps {
  children: ReactNode;
  requiredRole: UserRole;
  fallback?: ReactNode;
}

/**
 * Does the account have the role? Every role it holds counts (`roles` from
 * /api/auth/user, like useRoleAuth), not only the role column: an organiser
 * whose column said "participant" or "venue_provider" was refused the
 * organiser dashboard and sent to another one (Tim, 13 and 14 Dec).
 * Everyone is a participant.
 */
export function accountHasRole(
  user: { role?: string | null; roles?: string[] | null } | null | undefined,
  requiredRole: string,
): boolean {
  if (!user) return false;
  if (requiredRole === "participant") return true;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  return (
    user.role === requiredRole ||
    user.role === "admin" ||
    roles.includes(requiredRole) ||
    roles.includes("admin")
  );
}

export default function DashboardGuard({
  children,
  requiredRole,
  fallback
}: DashboardGuardProps) {
  const { user, isLoading } = useAuth();
  const roles: string[] | null = isLoading ? null : ((user as any)?.roles ?? []);
  const { mode } = useAppMode(roles, user as any);
  const isAuthorized = accountHasRole(user as any, requiredRole);

  useEffect(() => {
    if (isLoading || user) return;
    // Signed out: sign in, then come back here.
    const returnTo = window.location.pathname + window.location.search;
    window.location.href = `/login?returnTo=${encodeURIComponent(returnTo)}`;
  }, [isLoading, user]);

  if (isLoading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (isAuthorized) return <>{children}</>;
  if (fallback) return <>{fallback}</>;

  // An account without the role. No redirect: sending it to "its own"
  // dashboard is what made the app look as if it switched role by itself.
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
      <Card className="w-full max-w-md">
        <CardContent className="p-8 text-center">
          <div className="w-16 h-16 mx-auto mb-4 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center">
            <Shield className="h-8 w-8 text-gray-500" />
          </div>
          <h2 className="text-xl font-semibold mb-2 text-gray-900 dark:text-white">
            This page is for the {roleName(requiredRole)} role
          </h2>
          <p className="text-gray-600 dark:text-gray-300 mb-6">
            Your account does not have it.
          </p>
          <Button asChild>
            <Link href={modeHome(mode)}>Back to Home</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
