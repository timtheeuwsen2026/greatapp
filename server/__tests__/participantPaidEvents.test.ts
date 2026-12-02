import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import { canHostEvents, hasPaidTickets, PAID_EVENT_HOSTS_ONLY_MESSAGE } from "@shared/partnerAccess";

/**
 * Tim, 2 Dec: a participant can post an idea (free, with "I'm in"), but not a
 * paid event. Every route that turns a draft or a payload into an event refuses
 * a participant's paid one with the same message, using the shared rule
 * (canHostEvents + hasPaidTickets in shared/partnerAccess). Drafts and idea
 * postings stay open to any signed-in account.
 */
const routes = readFileSync(join(process.cwd(), "server/routes.ts"), "utf8");

function handler(signature: string): string {
  const start = routes.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  const next = routes.indexOf("\n  app.", start + signature.length);
  return routes.slice(start, next === -1 ? undefined : next);
}

describe("paid events are for hosts", () => {
  it.each([
    'app.post("/api/experience-drafts/:id/publish"',
    'app.post("/api/experiences", isAuthenticated',
    'app.put("/api/experiences/:id"',
    'app.post("/api/trips/:id/submit"',
  ])("%s refuses a participant's paid event", (signature) => {
    const body = handler(signature);
    expect(body).toContain("canHostEvents(");
    expect(body).toContain("PAID_EVENT_HOSTS_ONLY_MESSAGE");
  });

  it("checks the price before creating anything", () => {
    const body = handler('app.post("/api/experience-drafts/:id/publish"');
    expect(body.indexOf("hasPaidTickets(")).toBeLessThan(body.indexOf("storage.createExperience("));
  });

  it.each([
    "app.post('/api/experience-drafts'",
    "app.put('/api/experience-drafts/:id'",
    'app.post("/api/collab/ideas", isAuthenticated',
    'app.put("/api/collab/ideas/:id"',
  ])("%s stays open to any signed-in account", (signature) => {
    const body = handler(signature);
    expect(body).not.toContain("canHostEvents(");
    expect(body).not.toContain("isPartnerRole(");
  });
});

describe("publishing a draft", () => {
  async function publish(role: string, draftExtras: Record<string, unknown>) {
    const draft = { id: "d1", creatorId: "pat", title: "Sunrise swim", ...draftExtras };
    const createExperience = vi.fn(async (data: any) => ({ id: "e1", ...data }));
    const route = routeFunction("/api/experience-drafts/:id/publish", {
      storage: {
        getExperienceDraftById: async () => draft,
        getUser: async () => ({ id: "pat", role }),
        createExperience,
        deleteExperienceDraft: async () => {},
        linkCollabIdeasToExperience: async () => {},
      },
      resolveCurrentUserId: () => "pat",
      checkIsAdmin: async () => false,
      validateDraftForPublication: () => ({ isValid: true, errors: [] }),
      buildExperienceFromBuilderPayload: (_d: any, owner: string) => ({ title: "Sunrise swim", creatorId: owner }),
      resolveUniqueExperienceSlug: async () => "sunrise-swim",
      logUntrackedVenueDeal: () => {},
      syncBuilderParticipantRoles: async () => {},
      syncPartnersForExperience: async () => {},
      notifyCreatorEventSubmittedForReview: async () => {},
      getAppBaseUrl: () => "https://great",
      canHostEvents, hasPaidTickets, PAID_EVENT_HOSTS_ONLY_MESSAGE,
    }, "post");
    const response = routeResponse();
    await route({ params: { id: "d1" }, body: {} }, response);
    return { response, createExperience };
  }

  it("refuses a participant's paid event, with a clear message", async () => {
    const { response, createExperience } = await publish("participant", {
      ticketSkus: [{ pricingMode: "fixed", pricePerPerson: 15 }],
    });
    expect(response.statusCode).toBe(403);
    expect(response.body.message).toBe(PAID_EVENT_HOSTS_ONLY_MESSAGE);
    expect(createExperience).not.toHaveBeenCalled();
  });

  it("lets a participant publish a free one", async () => {
    const { response } = await publish("participant", { ticketSkus: [{ pricingMode: "free_rsvp", pricePerPerson: 0 }] });
    expect(response.statusCode).toBe(201);
  });

  it("lets an organiser publish a paid one", async () => {
    const { response } = await publish("creator", { pricePerPerson: 20 });
    expect(response.statusCode).toBe(201);
  });
});
