import { createContext, useCallback, useContext, useState, useEffect, useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { User } from "@shared/schema";
import { supabase } from "@/lib/supabase";
import { queryClient } from "@/lib/queryClient";
import { setAccessToken } from "@/lib/authToken";
import { signInHome } from "@/lib/appMode";

// ─── Where a fresh sign-in lands ──────────────────────────────────────────────
// The home of the mode in use on this device (signInHome), the same place the
// role switch in the profile menu opens. It used to be a dashboard picked from
// the account's role column, and it ran on "/" too: Supabase fires SIGNED_IN
// on session restores, so every app start on the Swipe tab bounced an
// organiser whose row said "venue_provider" to the venue dashboard, as if the
// app had switched to venue by itself (Tim, 13 Dec). Now only the sign-in
// pages redirect, and only to the mode that is in use.
function redirectAfterSignIn(user: User) {
  const current = window.location.pathname;
  if (current !== "/login" && current !== "/signup") return;

  // If the user was sent to login from somewhere specific (e.g. a booking flow),
  // return them there instead. Only allow internal paths to avoid open-redirects
  // (must start with a single "/").
  const returnTo = new URLSearchParams(window.location.search).get("returnTo");
  if (returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")) {
    window.location.replace(returnTo);
    return;
  }

  window.location.replace(signInHome(user as any));
}

// ─── Module-level token store ────────────────────────────────────────────────
async function fetchDbUser(token: string): Promise<User | null> {
  const res = await fetch("/api/auth/user", {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Unable to refresh account (${res.status})`);
  return res.json();
}

// ─── Context ─────────────────────────────────────────────────────────────────
interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  refreshUser: () => Promise<User | null>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  isLoading: true,
  isAuthenticated: false,
  refreshUser: async () => null,
});

// ─── Provider — mount ONCE at the app root ───────────────────────────────────
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined); // undefined = loading
  const currentUserRef = useRef<User | null>(null);
  const handledTokenRef = useRef<string | null>(null);

  const setCurrentUser = (nextUser: User | null) => {
    // Keep the existing object when the account is unchanged. A fresh identity
    // here re-renders every page in the app, and syncVisibleSession runs this on
    // every tab switch — including the focus event fired when a native file
    // picker closes, which is constant while filling in a venue or event form.
    const previous = currentUserRef.current;
    if (previous && nextUser && JSON.stringify(previous) === JSON.stringify(nextUser)) {
      return;
    }
    currentUserRef.current = nextUser;
    setUser(nextUser);
  };

  const refreshUser = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) {
      setAccessToken(null);
      handledTokenRef.current = null;
      setCurrentUser(null);
      return null;
    }

    setAccessToken(token);
    const dbUser = await fetchDbUser(token);
    handledTokenRef.current = token;
    // On screen before this resolves. A page opened right after it (the venue
    // dashboard after publishing or taking over a venue) otherwise still read
    // the old roles for a moment and said "Access Denied".
    flushSync(() => setCurrentUser(dbUser));
    // Only rewrite the cache when the account actually changed — a new object
    // here invalidates memoisation across every component reading this query.
    if (JSON.stringify(queryClient.getQueryData(["/api/auth/user"])) !== JSON.stringify(dbUser)) {
      queryClient.setQueryData(["/api/auth/user"], dbUser);
    }
    return dbUser;
  }, []);

  useEffect(() => {
    // Hydrate from existing session on mount
    refreshUser().catch((error) => {
      console.error("Unable to load the current account:", error);
      setCurrentUser(null);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === "SIGNED_OUT") {
        setAccessToken(null);
        handledTokenRef.current = null;
        setCurrentUser(null);
        queryClient.clear();
        return;
      }

      if (session?.access_token) {
        setAccessToken(session.access_token);

        if (event === "SIGNED_IN" && handledTokenRef.current === session.access_token && currentUserRef.current) {
          return;
        }

        if (event === "SIGNED_IN" || event === "USER_UPDATED") {
          // Real identity change — refetch DB user and bust cached data
          const previousUserId = currentUserRef.current?.id;
          // Signed in, account not here yet: that is "loading", not "signed
          // out". Pages that check the role (the admin dashboard above all)
          // otherwise refused the admin in this gap and sent them away, and
          // the full dashboard only appeared after a refresh.
          if (!currentUserRef.current) setUser(undefined);
          let dbUser: User | null = null;
          try {
            dbUser = await fetchDbUser(session.access_token) ?? null;
          } catch (error) {
            console.error("Unable to load the signed-in account:", error);
            dbUser = currentUserRef.current;
          }
          const nextUserId = dbUser?.id;
          handledTokenRef.current = session.access_token;
          setCurrentUser(dbUser);

          if (event === "USER_UPDATED" || (previousUserId && nextUserId && previousUserId !== nextUserId)) {
            queryClient.invalidateQueries();
          }
          // A fresh sign-in on the sign-in page: on to the mode's home.
          if (event === "SIGNED_IN" && dbUser) {
            redirectAfterSignIn(dbUser);
          }
        }
        // TOKEN_REFRESHED: token already updated above — don't refetch or invalidate
      }
    });

    return () => subscription.unsubscribe();
  }, [refreshUser]);

  useEffect(() => {
    const syncVisibleSession = () => {
      if (document.visibilityState === "visible" && currentUserRef.current) {
        void refreshUser().catch((error) => console.error("Unable to sync account role:", error));
      }
    };
    window.addEventListener("focus", syncVisibleSession);
    document.addEventListener("visibilitychange", syncVisibleSession);
    return () => {
      window.removeEventListener("focus", syncVisibleSession);
      document.removeEventListener("visibilitychange", syncVisibleSession);
    };
  }, [refreshUser]);

  return (
    <AuthContext.Provider value={{
      user: user ?? null,
      isLoading: user === undefined,
      isAuthenticated: !!user,
      refreshUser,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────
export function useAuth() {
  return useContext(AuthContext);
}
