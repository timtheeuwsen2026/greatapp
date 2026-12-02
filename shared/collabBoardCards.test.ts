import { describe, expect, it } from "vitest";
import { dealRoomRequestBody, initialsOf, requestMessage, toCommunityCard, toPlaceCard } from "./collabBoardCards";

describe("collab board cards (board ST3)", () => {
  it("makes initials", () => {
    expect(initialsOf("Good Soles Run Club")).toBe("GS");
    expect(initialsOf("raro")).toBe("RA");
  });

  it("shows a community with what it looks for, never contact details", () => {
    const card = toCommunityCard({
      userId: "u1",
      displayName: "Good Soles Run Club",
      city: "Barcelona",
      tagline: "Looks for a coffee place after the Sunday run",
      lookingFor: ["venue", "food_drink"],
      openToPerks: true,
      payoutEmail: "secret@example.com",
    } as any);
    expect(card).toMatchObject({ kind: "community", userId: "u1", initials: "GS", city: "Barcelona", looksFor: "Looks for a coffee place after the Sunday run" });
    expect(card.tags).toContain("Open to perks");
    expect(JSON.stringify(card)).not.toContain("secret@");
  });

  it("shows a place with its quiet times and offers, and drops one with no owner", () => {
    const card = toPlaceCard({
      id: "v1",
      createdBy: "owner",
      name: "Raro Coffee",
      city: "Barcelona",
      friendlyAddress: "Poblenou",
      standingCapacity: 30,
      quietSlots: ["sat:morning"],
      addonCatalog: [{ name: "Coffee", groupDiscountNote: "10% off for the group", active: true }, { name: "Cake", active: false }],
    });
    expect(card).toMatchObject({ venueId: "v1", userId: "owner", area: "Poblenou" });
    expect(card?.when).toContain("up to 30 people");
    expect(card?.offers).toEqual(["Space", "Coffee", "10% off for the group"]);
    expect(toPlaceCard({ id: "v2", createdBy: null, name: "X" })).toBeNull();
  });

  it("pre-fills the request and sends it to the other side as a deal room on the venue", () => {
    const message = requestMessage({ to: "Raro Coffee", fromName: "Good Soles", direction: "community_to_place", moment: "Sat 12 Dec" });
    expect(message).toContain("Hi Raro Coffee, we are Good Soles");
    expect(message).toContain("Sat 12 Dec would suit us.");
    const place = { venueId: "v1", name: "Raro Coffee", userId: "owner" };
    const community = { name: "Good Soles", userId: "club" };
    expect(dealRoomRequestBody({ place, community, direction: "community_to_place", message })).toMatchObject({
      subjectType: "open_event", subjectId: "v1", venueId: "v1", counterpartId: "owner",
    });
    expect(dealRoomRequestBody({ place, community, direction: "place_to_community", message }).counterpartId).toBe("club");
  });
});
