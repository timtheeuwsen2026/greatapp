import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { AppPushTokenSync } from "@/components/AppPushTokenSync";
import { audiencePayload } from "@/components/AdminPushNotifications";

const { auth, apiRequest } = vi.hoisted(() => ({
  auth: { user: null as any, isLoading: false },
  apiRequest: vi.fn(async (..._args: any[]) => ({ json: async () => ({ ok: true }) })),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: any[]) => (apiRequest as any)(...args) }));


const TOKEN = "fcm-token-for-this-phone-0123456789";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  auth.user = null;
  auth.isLoading = false;
  apiRequest.mockClear();
  fetchMock = vi.fn(async () => ({ ok: true }));
  (globalThis as any).fetch = fetchMock;
});

afterEach(() => {
  delete (window as any).AppForge;
});

function app(token: string | null) {
  (window as any).AppForge = { native: true, platform: "ios", push: { getToken: () => token } };
}

describe("AppPushTokenSync", () => {
  it("does nothing in a normal browser", () => {
    auth.user = { id: "u1" };
    render(<AppPushTokenSync />);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("saves the phone's token for the signed-in member", () => {
    app(TOKEN);
    auth.user = { id: "u1" };
    render(<AppPushTokenSync />);
    expect(apiRequest).toHaveBeenCalledWith("POST", "/api/push/token", { token: TOKEN, platform: "ios" });
  });

  it("saves a token that arrives later, once", () => {
    app(null);
    auth.user = { id: "u1" };
    render(<AppPushTokenSync />);
    expect(apiRequest).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new CustomEvent("appforge:push-token", { detail: { token: TOKEN, platform: "android" } }));
      window.dispatchEvent(new CustomEvent("appforge:push-token", { detail: { token: TOKEN, platform: "android" } }));
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith("POST", "/api/push/token", { token: TOKEN, platform: "android" });
  });

  it("unlinks the phone when the member signs out, not while the session is checked", () => {
    app(TOKEN);
    auth.user = { id: "u1" };
    const view = render(<AppPushTokenSync />);
    auth.user = null;
    auth.isLoading = true;
    view.rerender(<AppPushTokenSync />);
    expect(fetchMock).not.toHaveBeenCalled();
    auth.isLoading = false;
    view.rerender(<AppPushTokenSync />);
    expect(fetchMock).toHaveBeenCalledWith("/api/push/token/forget", expect.objectContaining({ method: "POST", body: JSON.stringify({ token: TOKEN }) }));
  });
});

describe("audiencePayload", () => {
  it("waits for a complete choice", () => {
    const fields = { email: "", city: "", interest: "" };
    expect(audiencePayload("member", fields)).toBeNull();
    expect(audiencePayload("member", { ...fields, email: "tim@example.com" })).toEqual({ audience: "member", email: "tim@example.com" });
    expect(audiencePayload("city", { ...fields, city: "Barcelona" })).toEqual({ audience: "city", city: "Barcelona" });
    expect(audiencePayload("interest", fields)).toBeNull();
    expect(audiencePayload("everyone", fields)).toEqual({ audience: "everyone" });
  });
});
