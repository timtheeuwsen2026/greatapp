import { describe, expect, it } from "vitest";
import { cleanExtraCities, servesCity } from "./cities";
import { cardFitsCity, type MatchCard } from "./match";

// Tim, 21 Dec (point 124): venue cards are filtered by city, promoters and
// brands show in every city, communities in their home city plus the extra
// cities they added.
const card = (type: MatchCard["type"], city: string | null, extraCities?: string[]) => ({ type, city, extraCities });

describe("cards per city", () => {
  it("keeps a venue and an event in their own city", () => {
    expect(cardFitsCity(card("venue", "Barcelona"), "Barcelona")).toBe(true);
    expect(cardFitsCity(card("venue", "Amsterdam"), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("venue", "Ubud"), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("venue", ""), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("event", "Amsterdam"), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("event", "Amsterdam"), "Amsterdam")).toBe(true);
  });

  it("shows brands, promoters and starter ideas in every city", () => {
    for (const type of ["brand", "promoter", "starter"] as const) {
      expect(cardFitsCity(card(type, null), "Barcelona")).toBe(true);
      expect(cardFitsCity(card(type, "Amsterdam"), "Barcelona")).toBe(true);
    }
  });

  it("shows a community at home and in the cities it added, nowhere else", () => {
    expect(cardFitsCity(card("community", "Amsterdam"), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("community", "Amsterdam", ["Barcelona"]), "Barcelona")).toBe(true);
    expect(cardFitsCity(card("community", "Amsterdam", ["Barcelona"]), "Amsterdam")).toBe(true);
    expect(cardFitsCity(card("community", "RIVERDALE", []), "Barcelona")).toBe(false);
  });

  it("shows a collab idea in its city, and one without a city everywhere", () => {
    expect(cardFitsCity(card("collab_idea", "Amsterdam"), "Barcelona")).toBe(false);
    expect(cardFitsCity(card("collab_idea", null), "Barcelona")).toBe(true);
  });

  it("leaves nothing out under All cities", () => {
    for (const type of ["venue", "event", "community", "collab_idea"] as const) {
      expect(cardFitsCity(card(type, "Ubud"), "all")).toBe(true);
    }
  });
});

describe("extra cities", () => {
  it("stores known spellings once, without the home city", () => {
    expect(cleanExtraCities(["amsterdam", "Amsterdam ", "barcelona", 4, ""], "Barcelona")).toEqual(["Amsterdam"]);
    expect(cleanExtraCities("Amsterdam", "Barcelona")).toEqual([]);
    expect(cleanExtraCities(null, null)).toEqual([]);
  });

  it("matches the home city and the added ones", () => {
    expect(servesCity({ city: "Barcelona", extraCities: ["Amsterdam"] }, "amsterdam")).toBe(true);
    expect(servesCity({ city: "Barcelona" }, "Amsterdam")).toBe(false);
  });
});
