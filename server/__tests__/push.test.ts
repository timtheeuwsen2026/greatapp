import { describe, it, expect, beforeEach } from "vitest";
import { generateKeyPairSync, createVerify } from "node:crypto";
import {
  fcmMessage,
  outcomeOf,
  readServiceAccount,
  resetPushTokenCache,
  sendToTokens,
  sendToTopic,
  type ServiceAccount,
} from "../push";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account: ServiceAccount = {
  project_id: "great-experiences-80985",
  client_email: "push@great-experiences-80985.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function fakeFetch(answer: (url: string, body: any) => { status: number; json?: any }) {
  const calls: Array<{ url: string; init: any }> = [];
  const impl = async (url: string, init?: any) => {
    calls.push({ url, init });
    if (url === "https://oauth2.googleapis.com/token") {
      return { ok: true, status: 200, json: async () => ({ access_token: "ya29.test", expires_in: 3600 }) };
    }
    const r = answer(url, JSON.parse(init.body));
    return { ok: r.status < 300, status: r.status, json: async () => r.json ?? {} };
  };
  return { impl, calls };
}

beforeEach(() => resetPushTokenCache());

describe("readServiceAccount", () => {
  it("reads the JSON, plain or base64, and restores the key's newlines", () => {
    const json = JSON.stringify({ ...account, private_key: account.private_key.replace(/\n/g, "\\n") });
    expect(readServiceAccount({ FIREBASE_SERVICE_ACCOUNT: json })?.private_key).toBe(account.private_key);
    const b64 = Buffer.from(JSON.stringify(account)).toString("base64");
    expect(readServiceAccount({ FIREBASE_SERVICE_ACCOUNT_BASE64: b64 })?.project_id).toBe("great-experiences-80985");
  });

  it("is null when missing or broken, so the admin screen says it isn't set up", () => {
    expect(readServiceAccount({})).toBeNull();
    expect(readServiceAccount({ FIREBASE_SERVICE_ACCOUNT: "{not json" })).toBeNull();
    expect(readServiceAccount({ FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: "x" }) })).toBeNull();
  });
});

describe("fcmMessage", () => {
  it("carries the link the app opens on tap", () => {
    const m = fcmMessage({ token: "t1" }, { title: "Hi", body: "There", link: "/experiences" }).message;
    expect(m.token).toBe("t1");
    expect(m.notification).toEqual({ title: "Hi", body: "There" });
    expect(m.data).toEqual({ link: "/experiences" });
  });
});

describe("outcomeOf", () => {
  it("only drops tokens FCM says are gone", () => {
    expect(outcomeOf(200, null)).toBe("sent");
    expect(outcomeOf(404, { error: { status: "NOT_FOUND" } })).toBe("gone");
    expect(outcomeOf(400, { error: { status: "INVALID_ARGUMENT", details: [{ errorCode: "UNREGISTERED" }] } })).toBe("gone");
    expect(outcomeOf(400, { error: { status: "INVALID_ARGUMENT", message: "The registration token is not a valid FCM registration token" } })).toBe("gone");
    // A problem with the message itself must not delete every phone.
    expect(outcomeOf(400, { error: { status: "INVALID_ARGUMENT", message: "Invalid JSON payload" } })).toBe("failed");
    expect(outcomeOf(500, null)).toBe("failed");
  });
});

describe("sendToTokens", () => {
  it("signs a service-account JWT and sends one message per phone", async () => {
    const { impl, calls } = fakeFetch((_url, body) => {
      const token = body.message.token;
      if (token === "gone") return { status: 404, json: { error: { status: "NOT_FOUND" } } };
      if (token === "broken") return { status: 500 };
      return { status: 200 };
    });
    const report = await sendToTokens(["a", "b", "a", "gone", "broken"], { title: "T", body: "B" }, { account, fetchImpl: impl });
    expect(report).toEqual({ sent: 2, failed: 1, goneTokens: ["gone"] });

    const tokenCall = calls[0];
    expect(tokenCall.url).toBe("https://oauth2.googleapis.com/token");
    const assertion = new URLSearchParams(tokenCall.init.body).get("assertion")!;
    const [h, c, s] = assertion.split(".");
    const verify = createVerify("RSA-SHA256");
    verify.update(`${h}.${c}`);
    expect(verify.verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(claims.iss).toBe(account.client_email);
    expect(claims.scope).toBe("https://www.googleapis.com/auth/firebase.messaging");

    const sends = calls.slice(1);
    expect(sends).toHaveLength(4);
    expect(sends[0].url).toBe("https://fcm.googleapis.com/v1/projects/great-experiences-80985/messages:send");
    expect(sends[0].init.headers.Authorization).toBe("Bearer ya29.test");
  });

  it("reuses the access token within the hour", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200 }));
    await sendToTokens(["a"], { title: "T", body: "B" }, { account, fetchImpl: impl });
    await sendToTokens(["b"], { title: "T", body: "B" }, { account, fetchImpl: impl });
    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
  });

  it("does nothing without phones", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200 }));
    expect(await sendToTokens([], { title: "T", body: "B" }, { account, fetchImpl: impl })).toEqual({ sent: 0, failed: 0, goneTokens: [] });
    expect(calls).toHaveLength(0);
  });
});

describe("sendToTopic", () => {
  it("sends to everyone with the app through the 'all' topic", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200 }));
    expect(await sendToTopic("all", { title: "T", body: "B" }, { account, fetchImpl: impl })).toBe(true);
    expect(JSON.parse(calls[1].init.body).message.topic).toBe("all");
  });
});
