import { describe, expect, it } from "vitest";
import { distanceMetres, formatDistance, fromGeoapify, fromOverpass, overpassQuery } from "./nearbyPlaces";

const centre = { lat: 41.4, lng: 2.2 };

describe("places near you (board ST4)", () => {
  it("asks Overpass for named places of the picked kinds around the centre", () => {
    const query = overpassQuery(["cafes", "studios"], centre, 1000);
    expect(query).toContain('nwr["amenity"="cafe"]["name"](around:1000,41.40000,2.20000);');
    expect(query).toContain('nwr["sport"~"yoga|pilates|dance"]["name"]');
    expect(query).not.toContain("leisure\"=\"park");
    expect(query).toMatch(/out center tags/);
  });

  it("reads Overpass nodes and ways, nearest first, and skips unnamed ones", () => {
    const places = fromOverpass({
      elements: [
        { type: "way", id: 2, center: { lat: 41.41, lon: 2.2 }, tags: { name: "Parc", leisure: "park" } },
        { type: "node", id: 1, lat: 41.4005, lon: 2.2, tags: { name: "Raro", amenity: "cafe", "addr:street": "Carrer X", "addr:housenumber": "3", "addr:suburb": "Poblenou" } },
        { type: "node", id: 3, lat: 41.4, lon: 2.2, tags: { amenity: "cafe" } },
      ],
    }, centre, ["cafes", "parks"]);
    expect(places.map((place) => place.name)).toEqual(["Raro", "Parc"]);
    expect(places[0]).toMatchObject({ id: "osm-node-1", category: "cafes", area: "Poblenou", address: "Carrer X 3" });
    expect(places[1].category).toBe("parks");
  });

  it("reads Geoapify features", () => {
    const [place] = fromGeoapify({
      features: [{ properties: { name: "Café", lat: 41.401, lon: 2.2, place_id: "abc", distance: 111, suburb: "Born" } }],
    }, centre, "cafes");
    expect(place).toMatchObject({ id: "geo-abc", distance: 111, area: "Born", category: "cafes" });
  });

  it("says the distance the way the board does", () => {
    expect(formatDistance(296)).toBe("300 m");
    expect(formatDistance(1100)).toBe("1.1 km");
    expect(distanceMetres(centre, { lat: 41.401, lng: 2.2 })).toBeGreaterThan(100);
  });
});
