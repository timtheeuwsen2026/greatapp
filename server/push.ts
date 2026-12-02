import { createSign } from "crypto";

/**
 * Firebase Cloud Messaging (HTTP v1) for the iOS and Android apps, without the
 * firebase-admin SDK: a service-account JWT is exchanged for an access token
 * (cached for its hour), then one request per phone.
 *
 * Server setting: FIREBASE_SERVICE_ACCOUNT = the service account JSON of the
 * Firebase project great-experiences-80985 (Firebase console → Project
 * settings → Service accounts → Generate new private key), pasted as one line,
 * or FIREBASE_SERVICE_ACCOUNT_BASE64 with the same file base64-encoded.
 */
export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface PushMessage {
  title: string;
  body: string;
  /** A path on the site ("/experiences/abc") the app opens when it is tapped. */
  link?: string;
}

export type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export function readServiceAccount(env: Record<string, string | undefined> = process.env): ServiceAccount | null {
  let raw = env.FIREBASE_SERVICE_ACCOUNT || "";
  if (!raw && env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    raw = Buffer.from(env.FIREBASE_SERVICE_ACCOUNT_BASE64, "base64").toString("utf8");
  }
  if (!raw.trim()) return null;
  try {
    const json = JSON.parse(raw);
    if (!json.project_id || !json.client_email || !json.private_key) return null;
    return {
      project_id: String(json.project_id),
      client_email: String(json.client_email),
      // Pasted into a one-line setting, the key's newlines often arrive as "\n".
      private_key: String(json.private_key).replace(/\\n/g, "\n"),
    };
  } catch {
    return null;
  }
}

const b64url = (text: string) => Buffer.from(text).toString("base64url");

let cachedToken: { value: string; expiresAt: number; account: string } | null = null;

export function resetPushTokenCache() {
  cachedToken = null;
}

async function accessToken(account: ServiceAccount, fetchImpl: FetchLike): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.account === account.client_email && cachedToken.expiresAt - 60 > now) {
    return cachedToken.value;
  }
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(account.private_key).toString("base64url");

  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${signature}`,
    }).toString(),
  });
  if (!res.ok) throw new Error(`Google sign-in for push failed (${res.status})`);
  const json = await res.json();
  cachedToken = { value: json.access_token, expiresAt: now + (Number(json.expires_in) || 3600), account: account.client_email };
  return cachedToken.value;
}

/** The FCM v1 request body. A tapped notification opens data.link in the app. */
export function fcmMessage(target: { token: string } | { topic: string }, msg: PushMessage) {
  return {
    message: {
      ...target,
      notification: { title: msg.title, body: msg.body },
      data: msg.link ? { link: msg.link } : {},
      android: { priority: "HIGH", notification: { sound: "default" } },
      apns: { payload: { aps: { sound: "default" } } },
    },
  };
}

export type SendOutcome = "sent" | "gone" | "failed";

/**
 * "gone": the phone uninstalled the app or the token expired, so the row can
 * go. Only FCM's own "this token" answers count; a 400 about the message itself
 * must not delete every token it was sent to.
 */
export function outcomeOf(status: number, body: any): SendOutcome {
  if (status >= 200 && status < 300) return "sent";
  const error = body?.error ?? {};
  const details: any[] = Array.isArray(error.details) ? error.details : [];
  const codes = [error.status, ...details.map((d) => d?.errorCode)].filter(Boolean);
  if (status === 404 || codes.includes("UNREGISTERED")) return "gone";
  if (status === 400 && codes.includes("INVALID_ARGUMENT") && /registration token/i.test(String(error.message ?? ""))) {
    return "gone";
  }
  return "failed";
}

export interface SendReport {
  sent: number;
  failed: number;
  goneTokens: string[];
}

export async function sendToTokens(
  tokens: string[],
  msg: PushMessage,
  opts: { account: ServiceAccount; fetchImpl?: FetchLike; concurrency?: number },
): Promise<SendReport> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const report: SendReport = { sent: 0, failed: 0, goneTokens: [] };
  const unique = Array.from(new Set(tokens.filter(Boolean)));
  if (unique.length === 0) return report;
  const bearer = await accessToken(opts.account, fetchImpl);
  const url = `https://fcm.googleapis.com/v1/projects/${opts.account.project_id}/messages:send`;

  let next = 0;
  async function worker() {
    while (next < unique.length) {
      const token = unique[next++];
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
          body: JSON.stringify(fcmMessage({ token }, msg)),
        });
        const body = res.ok ? null : await res.json().catch(() => null);
        const outcome = outcomeOf(res.status, body);
        if (outcome === "sent") report.sent++;
        else if (outcome === "gone") report.goneTokens.push(token);
        else report.failed++;
      } catch {
        report.failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 10, unique.length) }, worker));
  return report;
}

/** Everyone with the app, signed in or not: every install subscribes to "all". */
export async function sendToTopic(
  topic: string,
  msg: PushMessage,
  opts: { account: ServiceAccount; fetchImpl?: FetchLike },
): Promise<boolean> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const bearer = await accessToken(opts.account, fetchImpl);
  const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${opts.account.project_id}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(fcmMessage({ topic }, msg)),
  });
  return res.ok;
}
