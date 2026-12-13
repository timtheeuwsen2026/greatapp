import { describe, expect, it } from "vitest";
import { ideaFlowHrefWithPlace, readIdeaTitleFromSearch, readPlaceFromSearch, readVenueClaim, venueClaimHref } from "./placeHandoff";

describe("handing a place to the idea flow and to venue onboarding (board ST4)", () => {
  it("round-trips a place through the idea flow address", () => {
    const href = ideaFlowHrefWithPlace({ label: "Raro Coffee, Barcelona", city: "Barcelona", lat: 41.4, lng: 2.2, venueId: "v1" });
    expect(href.startsWith("/create-experience?start=idea&place=")).toBe(true);
    expect(readPlaceFromSearch(href.split("?")[1])).toEqual({
      place: "Raro Coffee, Barcelona", placeCity: "Barcelona", placeLat: 41.4, placeLng: 2.2, venueId: "v1",
    });
  });

  it("ignores a missing place and nonsense coordinates", () => {
    expect(readPlaceFromSearch("?start=idea")).toBeNull();
    expect(readPlaceFromSearch("?place=Park&placeLat=200&placeLng=2")).toMatchObject({ place: "Park", placeLat: null, placeLng: null, venueId: null });
  });

  it("prefills a venue claim", () => {
    const href = venueClaimHref({ name: "Café La Plata", address: "Carrer de la Mercè 28", city: "Barcelona" });
    expect(href.startsWith("/venues/new?venueType=daytime&")).toBe(true);
    expect(readVenueClaim(href.split("?")[1])).toEqual({ name: "Café La Plata", address: "Carrer de la Mercè 28", city: "Barcelona" });
    expect(readVenueClaim("")).toEqual({ name: "", address: "", city: "" });
  });
});

describe("readIdeaTitleFromSearch (Swipe: Start an idea with this)", () => {
  it("reads the title, tidied and cut to the limit", () => {
    expect(readIdeaTitleFromSearch("?start=idea&title=Kayak%20at%20%20sunset%20")).toBe("Kayak at sunset");
    expect(readIdeaTitleFromSearch("start=idea")).toBe("");
    expect(readIdeaTitleFromSearch(`?title=${"a".repeat(200)}`, 120)).toHaveLength(120);
  });
});
