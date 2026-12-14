import { describe, expect, it } from "vitest";
import {
  cardsForFilter,
  ideaFitsRole,
  interleaveCards,
  matchCardTypesFor,
  matchFilterOptions,
  matchRoleFor,
  progressLabel,
  starterIdeaHref,
  usualTermsCard,
  type MatchCard,
} from "./match";

const card = (type: MatchCard["type"], id: string): MatchCard => ({
  key: `${type}:${id}`, type, id, ownerId: type === "starter" ? null : `owner-${id}`, title: id, kicker: "", about: null,
  photoUrl: null, city: null, terms: [], slots: [], tags: [], progress: null, askMeFirst: false, href: null,
});

describe("Match: what each role sees (Tim, 79 and 79a)", () => {
  it("gives organisers venues, brands, promoters and collab ideas", () => {
    expect(matchCardTypesFor("creator")).toEqual(["venue", "brand", "promoter", "collab_idea"]);
  });
  it("gives venues communities, brands and collab ideas, never venues", () => {
    expect(matchCardTypesFor("venue_provider")).toEqual(["community", "brand", "collab_idea"]);
  });
  it("gives brands communities and promoters, never brands", () => {
    expect(matchCardTypesFor("sponsor")).toEqual(["community", "promoter", "collab_idea"]);
  });
  it("gives promoters events and organisers", () => {
    expect(matchCardTypesFor("promoter")).toEqual(["event", "community", "collab_idea"]);
  });
  it("gives a participant nothing, and an admin the organiser's stack", () => {
    expect(matchCardTypesFor("participant")).toEqual([]);
    expect(matchCardTypesFor(null)).toEqual([]);
    expect(matchCardTypesFor("admin")).toEqual(matchCardTypesFor("creator"));
  });

  it("uses the role in use when the account has it, else its first business role", () => {
    expect(matchRoleFor("venue_provider", ["participant", "creator", "venue_provider"])).toBe("venue_provider");
    expect(matchRoleFor("venue_provider", ["participant", "creator"])).toBe("creator");
    expect(matchRoleFor("participant", ["participant", "sponsor"])).toBe("sponsor");
    expect(matchRoleFor("admin", ["admin"])).toBe("creator");
    expect(matchRoleFor("participant", ["participant"])).toBeNull();
  });

  it("shows a collab idea only to the kind of partner it still looks for", () => {
    expect(ideaFitsRole(["venue", "community"], "venue_provider")).toBe(true);
    expect(ideaFitsRole(["venue", "community"], "creator")).toBe(true);
    expect(ideaFitsRole(["venue"], "sponsor")).toBe(false);
    expect(ideaFitsRole(["sponsor"], "sponsor")).toBe(true);
  });

  it("offers one light filter with only the role's types", () => {
    expect(matchFilterOptions(matchCardTypesFor("venue_provider")).map((option) => option.label))
      .toEqual(["All", "Communities", "Brands", "Collab ideas"]);
  });

  it("mixes the types and keeps starters for All and Collab ideas", () => {
    const cards = interleaveCards([card("venue", "v1"), card("venue", "v2"), card("brand", "b1"), card("collab_idea", "c1")]);
    expect(cards.map((entry) => entry.id)).toEqual(["v1", "b1", "c1", "v2"]);
    const response = { cards, starters: [card("starter", "s1")] };
    expect(cardsForFilter(response, "all").map((entry) => entry.id)).toEqual(["v1", "b1", "c1", "v2", "s1"]);
    expect(cardsForFilter(response, "venue").map((entry) => entry.id)).toEqual(["v1", "v2"]);
    expect(cardsForFilter(response, "collab_idea").map((entry) => entry.id)).toEqual(["c1", "s1"]);
  });

  it("says how far a collab idea with several partners is", () => {
    expect(progressLabel({ filled: 2, total: 5 })).toBe("2 of 5 filled");
    expect(progressLabel({ filled: 0, total: 1 })).toBeNull();
  });

  it("writes the venue's usual terms with amounts as the first card in the chat", () => {
    const text = usualTermsCard({ venueName: "Raro Coffee", terms: ["€25 per hour for the space", "Free spot after 7 people"], slots: ["Sat 20 Dec · 10:00 to 12:00 · Morning flow"] });
    expect(text).toContain("Usual terms at Raro Coffee:\n• €25 per hour for the space\n• Free spot after 7 people");
    expect(text).toContain("Open slots:\n• Sat 20 Dec");
    expect(usualTermsCard({ venueName: "X", terms: [] })).toBeNull();
  });

  it("hands a starter idea's words to the idea flow", () => {
    expect(starterIdeaHref({ title: "Run + coffee", about: "Easy run, then coffee." }))
      .toBe("/create-experience?start=idea&title=Run+%2B+coffee&about=Easy+run%2C+then+coffee.");
  });
});
