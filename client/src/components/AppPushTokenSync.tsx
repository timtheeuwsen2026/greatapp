import { useEffect, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest } from "@/lib/queryClient";
import { appPushToken, onAppPushToken } from "@/lib/appPush";

/**
 * In the app: links this phone's push token to the signed-in member, so
 * notifications can go to one person or a group (city, interest). On sign-out
 * the phone is unlinked, so it stops getting that member's notifications.
 * Renders nothing; does nothing in a normal browser.
 */
export function AppPushTokenSync() {
  const { user, isLoading } = useAuth();
  const userId = (user as any)?.id ?? null;
  const lastSaved = useRef<string | null>(null);
  const wasSignedIn = useRef(false);

  useEffect(() => {
    // The session check can briefly report "signed out" while it revalidates.
    if (isLoading) return;
    if (!userId) {
      if (wasSignedIn.current) {
        wasSignedIn.current = false;
        lastSaved.current = null;
        const current = appPushToken();
        if (current) {
          fetch("/api/push/token/forget", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: current.token }),
          }).catch(() => {});
        }
      }
      return;
    }
    wasSignedIn.current = true;
    return onAppPushToken(({ token, platform }) => {
      const key = `${userId}:${token}`;
      if (lastSaved.current === key) return;
      lastSaved.current = key;
      apiRequest("POST", "/api/push/token", { token, platform }).catch(() => {
        lastSaved.current = null;
      });
    });
  }, [userId, isLoading]);

  return null;
}
