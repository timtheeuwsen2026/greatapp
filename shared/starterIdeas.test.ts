import { describe, expect, it } from "vitest";
import { sanitiseDateOptions } from "./ideaDates";
import {
  momentId,
  readStarterInput,
  rollMoments,
  STARTER_SEEDS,
  starterMetaOf,
  todayIn,
  upcomingMoments,
} from "./starterIdeas";

describe("starter ideas (boards ST1, ST2)", () => {
  it("has the ten ideas of the board, each with a usual day and time", () => {
    expect(STARTER_SEEDS.map((seed) => seed.title)).toEqual([
      "Run + coffee", "Walk or hike", "Book club meetup", "Swim club", "HIIT in the park",
      "Expat meetup", "Yoga in the park", "Board games night", "Coworking day", "Sauna and cold plunge",
    ]);
    for (const seed of STARTER_SEEDS) expect(seed.time).toMatch(/^\d{2}:\d{2}$/);
  });

  it("makes three moments a week apart, strictly after today (Wed 2 Dec → Sat 5, 12, 19 Dec)", () => {
    expect(upcomingMoments(6, "09:00", "2026-12-02")).toEqual([
      { id: "d20261205", start: "2026-12-05", end: null, time: "09:00" },
      { id: "d20261212", start: "2026-12-12", end: null, time: "09:00" },
      { id: "d20261219", start: "2026-12-19", end: null, time: "09:00" },
    ]);
    // On the usual day itself, the first moment is next week.
    expect(upcomingMoments(3, "19:30", "2026-12-02")[0].start).toBe("2026-12-09");
  });

  it("keeps ids through sanitising, so votes stay on their moment", () => {
    const options = upcomingMoments(0, "10:00", "2026-12-02");
    expect(sanitiseDateOptions(options).map((option) => option.id)).toEqual(options.map((option) => option.id));
    expect(momentId("2027-01-03")).toBe("d20270103");
  });

  it("moves the moments forward: passed ones go, new ones join on the usual day", () => {
    const options = upcomingMoments(6, "09:00", "2026-12-02");
    expect(rollMoments(options, { day: 6, time: "09:00" }, "2026-12-03")).toBeNull();
    const rolled = rollMoments(options, { day: 6, time: "09:00" }, "2026-12-06");
    expect(rolled?.map((option) => option.start)).toEqual(["2026-12-12", "2026-12-19", "2026-12-26"]);
    expect(rolled?.[0].id).toBe("d20261212");
    // A moment today is still on.
    expect(rollMoments(options, { day: 6, time: "09:00" }, "2026-12-05")).toBeNull();
    // Without a usual day it only loses passed moments.
    expect(rollMoments(options, { day: null, time: null }, "2026-12-13")?.map((option) => option.start)).toEqual(["2026-12-19"]);
    // All passed: three fresh ones from today.
    expect(rollMoments(options, { day: 6, time: "09:00" }, "2027-01-01")?.map((option) => option.start))
      .toEqual(["2027-01-02", "2027-01-09", "2027-01-16"]);
  });

  it("reads the starter fields only from a starter idea", () => {
    expect(starterMetaOf({ isStarter: false, typeDetails: { starter: { group: "move" } } })).toBeNull();
    expect(starterMetaOf({ isStarter: true, typeDetails: { starter: { group: "move", activity: "running", needs: " A place ", day: "6", time: "09:00" } } }))
      .toEqual({ group: "move", activity: "running", needs: "A place", day: 6, time: "09:00" });
    expect(starterMetaOf({ isStarter: true, typeDetails: { starter: { group: "nope", activity: "nope", day: 9, time: "9am" } } }))
      .toEqual({ group: "social", activity: null, needs: null, day: null, time: null });
  });

  it("checks the admin form", () => {
    expect(() => readStarterInput({ title: " ", city: "Barcelona" })).toThrow(/title/);
    expect(() => readStarterInput({ title: "Run" })).toThrow(/city/);
    const input = readStarterInput({ title: "Run", photoUrl: "javascript:alert(1)", published: false }, "Amsterdam");
    expect(input).toMatchObject({ title: "Run", city: "Amsterdam", photoUrl: null, published: false });
    expect(readStarterInput({ title: "Run", city: "Barcelona", photoUrl: "https://x.test/a.jpg" }).photoUrl).toBe("https://x.test/a.jpg");
  });

  it("knows today in the city's own clock", () => {
    expect(todayIn("Europe/Madrid", new Date("2026-12-02T23:30:00Z"))).toBe("2026-12-03");
  });
});
