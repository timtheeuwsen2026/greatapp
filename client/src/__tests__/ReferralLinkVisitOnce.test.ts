import { afterEach, describe, expect, it, vi } from "vitest";
import { recordLinkVisitOnce } from "@/hooks/usePromoterAttribution";

describe("a referral link visit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is recorded once, even when the page redirects inside the app and keeps ?ref=", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    // /experience/… then /e/…: the same link seen twice on one page load.
    await recordLinkVisitOnce("PCODE1", "share-1");
    await recordLinkVisitOnce("PCODE1", "share-1");

    const posts = fetchMock.mock.calls.filter(([url]) => url === "/api/promoter-attribution");
    expect(posts).toHaveLength(1);
  });

  it("still records a different link", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    await recordLinkVisitOnce("PCODE2", null);
    await recordLinkVisitOnce("PCODE3", null);

    const posts = fetchMock.mock.calls.filter(([url]) => url === "/api/promoter-attribution");
    expect(posts).toHaveLength(2);
  });
});
