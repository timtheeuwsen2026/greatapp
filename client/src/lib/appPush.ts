// Personal notifications in the iOS and Android apps. The app's shell gets a
// Firebase push token for the phone and exposes it as
// window.AppForge.push.getToken(), firing "appforge:push-token" when it changes
// (app 1.0.0 build 4 and later, all builds have it). The site saves it for the
// signed-in member, and removes it when that member signs out on the phone.

interface ShellPush {
  getToken?(): string | null;
}

type Platform = "ios" | "android";

function shell(): { platform?: Platform; push?: ShellPush } | undefined {
  return typeof window === "undefined" ? undefined : ((window as any).AppForge as any);
}

export function appPushToken(): { token: string; platform: Platform } | null {
  const app = shell();
  const token = app?.push?.getToken?.();
  if (!token || (app?.platform !== "ios" && app?.platform !== "android")) return null;
  return { token, platform: app.platform };
}

/** Calls back with the phone's token now (when known) and whenever it changes. */
export function onAppPushToken(fn: (value: { token: string; platform: Platform }) => void): () => void {
  const current = appPushToken();
  if (current) fn(current);
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail || {};
    if (typeof detail.token === "string" && (detail.platform === "ios" || detail.platform === "android")) {
      fn({ token: detail.token, platform: detail.platform });
    }
  };
  window.addEventListener("appforge:push-token", listener);
  return () => window.removeEventListener("appforge:push-token", listener);
}
