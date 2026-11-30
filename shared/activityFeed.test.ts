import { describe, expect, it } from "vitest";
import { buildActivityFeed, firstNameOf, personIsShowable, type RawActivity } from "./activityFeed";

const person = (over: Partial<RawActivity> = {}): RawActivity => ({
  type: "booking",
  sourceId: "b1",
  createdAt: "2026-11-28T10:00:00Z",
  userId: "u1",
  firstName: "Anna",
  lastName: "Jansen",
  displayName: "Anna J.",
  email: "anna@example.com",
  avatarUrl: "https://img/anna.jpg",
  testAccount: false,
  hideFromActivity: false,
  profileVisibility: "Public",
  subject: "Sunset run",
  subjectId: "e1",
  location: "Barcelona",
  ...over,
});

describe("firstNameOf", () => {
  it("takes the first word of the first name, falling back to the profile name", () => {
    expect(firstNameOf("Anna Maria", "Whatever")).toBe("Anna");
    expect(firstNameOf(null, "Tim van Dijk")).toBe("Tim");
    expect(firstNameOf("  ", "")).toBeNull();
  });

  it("never returns an email address", () => {
    expect(firstNameOf("anna@example.com", null)).toBeNull();
    expect(firstNameOf("anna@example.com", "Anna K")).toBe("Anna");
  });
});

describe("personIsShowable", () => {
  it("shows an ordinary person", () => {
    expect(personIsShowable(person())).toBe(true);
  });

  it.each([
    ["switched Activity off", { hideFromActivity: true }],
    ["test account", { testAccount: true }],
    ["private profile", { profileVisibility: "private" }],
    ["deleted account", { email: "deleted+u1@users.invalid", firstName: null, lastName: null, displayName: null }],
    ["test name", { firstName: "QA", lastName: "Tester" }],
    ["no name at all", { firstName: null, lastName: null, displayName: null }],
    ["no user", { userId: null }],
  ])("hides a %s", (_label, over) => {
    expect(personIsShowable(person(over as Partial<RawActivity>))).toBe(false);
  });
});

describe("buildActivityFeed", () => {
  it("words every activity type", () => {
    const rows: RawActivity[] = [
      person({ type: "booking", sourceId: "1" }),
      person({ type: "idea_join", sourceId: "2", subject: "Sunset run and swim" }),
      person({ type: "idea_posted", sourceId: "3", subject: "Sunset run and swim" }),
      person({ type: "event_published", sourceId: "4" }),
      person({ type: "community_event", sourceId: "5", subject: "Beach clean-up" }),
      person({ type: "member_joined", sourceId: "6", subject: null }),
      person({ type: "group_joined", sourceId: "7", subject: "Run Club" }),
      person({ type: "review", sourceId: "8" }),
      person({ type: "check_in", sourceId: "9" }),
      { type: "venue_deal", sourceId: "10", createdAt: "2026-11-28T10:00:00Z", actorName: "Casa Azul", subject: "Late August dates" },
      { type: "event_confirmed", sourceId: "11", createdAt: "2026-11-28T10:00:00Z", subject: "Sunset run", subjectId: "e1" },
    ];
    const texts = buildActivityFeed(rows).map((item) => item.text);
    expect(texts).toEqual(expect.arrayContaining([
      "Anna joined Sunset run",
      "Anna is in for Sunset run and swim",
      "Anna posted an idea: Sunset run and swim",
      "Anna created Sunset run",
      "Anna created a community event: Beach clean-up",
      "Anna joined the community",
      "Anna joined the Run Club group",
      "Anna reviewed Sunset run",
      "Anna checked in at Sunset run",
      "Casa Azul posted a new deal: Late August dates",
      "Sunset run is confirmed — it's happening!",
    ]));
    expect(texts).toHaveLength(11);
  });

  it("shows first name and photo only — never the last name or email", () => {
    const [item] = buildActivityFeed([person()]);
    expect(item.firstName).toBe("Anna");
    expect(item.avatarUrl).toBe("https://img/anna.jpg");
    const json = JSON.stringify(item);
    expect(json).not.toContain("Jansen");
    expect(json).not.toContain("anna@example.com");
    expect(item).not.toHaveProperty("email");
    expect(item).not.toHaveProperty("lastName");
  });

  it("leaves hidden people out entirely instead of showing them as someone", () => {
    const feed = buildActivityFeed([
      person({ sourceId: "a", hideFromActivity: true }),
      person({ type: "idea_join", sourceId: "b", hideFromActivity: true }),
      person({ type: "member_joined", sourceId: "c", userId: "u2", firstName: "Bo" }),
    ]);
    expect(feed.map((item) => item.text)).toEqual(["Bo joined the community"]);
    expect(feed.some((item) => /someone/i.test(item.text))).toBe(false);
  });

  it("does not show a venue deal posted by a hidden or test account", () => {
    const deal = { type: "venue_deal" as const, sourceId: "d", createdAt: "2026-11-28T10:00:00Z", actorName: "Casa Azul", subject: "Dates" };
    expect(buildActivityFeed([{ ...deal, hideFromActivity: true }])).toEqual([]);
    expect(buildActivityFeed([{ ...deal, testAccount: true }])).toEqual([]);
  });

  it("adds one 'spots left' row per busy event, without naming anyone", () => {
    const feed = buildActivityFeed([
      person({ sourceId: "1", spotsLeft: 2, createdAt: "2026-11-28T12:00:00Z" }),
      person({ sourceId: "2", userId: "u2", firstName: "Bo", spotsLeft: 3, createdAt: "2026-11-28T11:00:00Z" }),
      person({ sourceId: "3", userId: "u3", hideFromActivity: true, subjectId: "e2", subject: "Yoga", spotsLeft: 1 }),
    ]);
    const lowSpots = feed.filter((item) => item.type === "low_spots");
    expect(lowSpots.map((item) => item.text)).toEqual(["Only 2 spots left in Sunset run", "Only 1 spot left in Yoga"]);
    expect(lowSpots.every((item) => item.firstName === null && item.userId === null)).toBe(true);
    // The hidden person's own booking row is not there.
    expect(feed.some((item) => item.text === "Anna joined Yoga")).toBe(false);
  });

  it("sorts newest first, drops duplicates and caps the length", () => {
    const rows = Array.from({ length: 40 }, (_, i) => person({
      sourceId: String(i),
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
    }));
    rows.push(person({ sourceId: "39", createdAt: "2026-11-01T00:39:00Z" }));
    const feed = buildActivityFeed(rows, 30);
    expect(feed).toHaveLength(30);
    expect(feed[0].id).toBe("booking-39");
    expect(new Set(feed.map((item) => item.id)).size).toBe(30);
  });

  it("links event rows to the event page", () => {
    const [item] = buildActivityFeed([person()]);
    expect(item.href).toBe("/experiences/e1");
  });
});
