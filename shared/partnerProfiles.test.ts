import { describe, expect, it } from "vitest";
import { brandProfileWords, categoryLabels, communityProfileWords, isBrandPromoter, needLabels } from "./partnerProfiles";

describe("labels", () => {
  it("reads new and old category ids and the free text for other", () => {
    expect(categoryLabels(["move", "sports_wellness", "other"], "Board games")).toEqual(["Move", "Board games"]);
    expect(needLabels(["venue", "other"], "A DJ")).toEqual(["Venue", "A DJ"]);
  });
});

describe("community profile", () => {
  it("builds the header and sections from what they filled in", () => {
    const words = communityProfileWords(
      {
        displayName: "Good Soles Run Club",
        city: "Barcelona",
        category: "move",
        lookingFor: ["venue", "food_drink"],
        expertiseTags: ["Running", "Coffee", "Move"],
        openToPerks: true,
      },
      2,
    );
    expect(words.kicker).toBe("COMMUNITY · MOVE");
    expect(words.subline).toBe("Barcelona · 2 upcoming events");
    expect(words.chips.map((chip) => chip.label)).toEqual(["Looking for a venue", "Move"]);
    expect(words.lookingFor).toEqual(["Venue", "Food & Drink"]);
    expect(words.interests).toEqual(["Move", "Running", "Coffee"]);
    expect(words.openTo).toEqual(["Perks or credits as part of a deal"]);
  });

  it("leaves out what is empty", () => {
    const words = communityProfileWords({ displayName: "Quiet" }, 0);
    expect(words).toMatchObject({ kicker: "COMMUNITY", subline: "", chips: [], lookingFor: [], interests: [] });
  });
});

describe("brand profile", () => {
  it("joins a sponsor profile and a brand promoter", () => {
    const words = brandProfileWords(
      { sponsorCategories: ["move", "outdoors"], targetAudience: "Runners 25-40", offering: "both", offerDescription: "Samples for 30 to 100 people", openToContact: true },
      { promoterType: "brand", city: "Barcelona", category: "move", promotesCategories: ["recover"], typicalReach: "8,000 followers", openToCommissionDeals: true },
    );
    expect(words.kicker).toBe("BRAND · SPONSOR · PROMOTER");
    expect(words.subline).toBe("Move · Barcelona");
    expect(words.chips.map((chip) => chip.label)).toEqual(["Open to collab", "Goods", "Sponsorship", "Commission deals"]);
    expect(words.offers).toEqual([
      { label: "Goods and sponsorship", value: "Samples for 30 to 100 people" },
      { label: "Reach", value: "8,000 followers" },
    ]);
    expect(words.lookingFor).toEqual(["Move", "Outdoors", "Recover"]);
    expect(words.lookingForRows).toEqual([
      { label: "Audience", value: "Runners 25-40" },
      { label: "City", value: "Barcelona" },
    ]);
  });

  it("is not open to collab when a sponsor switched contact off", () => {
    expect(brandProfileWords({ offering: "product", openToContact: false }, null).openToCollab).toBe(false);
  });

  it("counts only brand promoters as brands", () => {
    expect(isBrandPromoter({ promoterType: "brand" })).toBe(true);
    expect(isBrandPromoter({ promoterType: "influencer" })).toBe(false);
  });
});

describe("venue words", () => {
  it("says the group size the venue wants", async () => {
    const { groupSizeLabel, venueTypeLabel } = await import("./partnerProfiles");
    expect(groupSizeLabel(10, 30)).toBe("Groups of 10 to 30");
    expect(groupSizeLabel(10, null)).toBe("Groups from 10");
    expect(groupSizeLabel(null, 30)).toBe("Groups up to 30");
    expect(groupSizeLabel(null, undefined)).toBe("");
    expect(venueTypeLabel({ categories: ["Co-working Space"] })).toBe("Co-working Space");
    expect(venueTypeLabel({ categories: [], venueType: "daytime" })).toBe("Daytime space");
  });
});
