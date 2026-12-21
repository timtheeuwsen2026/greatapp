import { describe, expect, it, vi } from "vitest";

/**
 * The map link in a buyer's booking email: the same place the event page's
 * map opens. It asked Google for the place's name alone ("query=Westerpark"),
 * so a name found in more than one city could open the wrong one.
 */

vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: {} }));

const { bookingWhenWhereRows } = await import("../notifications");
const { mapSearchUrl, mapTarget } = await import("@shared/mapLink");

const mapOf = (experience: any) => bookingWhenWhereRows(experience).find((row) => row.label === "Map")?.value;

const westerpark = {
  title: "Picnic",
  startDate: new Date("2027-01-08T12:00:00Z"),
  startTime: "12:00",
  city: "Amsterdam",
  venue: null,
  location: "Westerpark",
};

describe("the map link of a booking email", () => {
  it("adds the city to the words when the event has no pin", () => {
    expect(mapOf(westerpark)).toBe("https://www.google.com/maps/search/?api=1&query=Westerpark%2C%20Amsterdam");
  });

  it("uses the event's pin when it has one", () => {
    expect(mapOf({ ...westerpark, latitude: 52.3863, longitude: 4.8752 })).toBe("https://www.google.com/maps/search/?api=1&query=52.3863%2C4.8752");
  });

  it("opens what the event page's map opens", () => {
    const event = { ...westerpark, venue: "Café Westergas", location: "Pazzanistraat 1" };
    const page = mapTarget({ name: event.venue, address: event.location, city: event.city });
    expect(mapOf(event)).toBe(mapSearchUrl(page!));
  });
});
