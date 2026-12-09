import { describe, expect, it } from "vitest";
import { defaultUsualTerm, usualTermLine, usualTermLines, usualTermsInputSchema } from "./venueUsualTerms";

describe("a venue's usual terms (Slot 6)", () => {
  it("starts each term with the board's example amounts", () => {
    expect(defaultUsualTerm("space_fee")).toMatchObject({ amount: 25, unit: "hour" });
    expect(defaultUsualTerm("milestone_barter")).toMatchObject({ target: 7, reward: "Free spot" });
    expect(defaultUsualTerm("commission_per_ticket")).toMatchObject({ percentage: 10 });
  });

  it("says every term with its amount, for Match cards and the deal card", () => {
    expect(usualTermLine({ type: "space_fee", amount: 25, unit: "hour", currency: "EUR" })).toBe("€25 per hour for the space");
    expect(usualTermLine({ type: "milestone_barter", target: 7, reward: "Free spot" })).toBe("Free spot after 7 people");
    expect(usualTermLine({ type: "commission_per_ticket", percentage: 10 })).toBe("10% of ticket and add-on sales");
    expect(usualTermLine({ type: "member_discount", percentage: 15 })).toBe("15% off for the group's members");
    expect(usualTermLine({ type: "free_to_use" })).toBe("Free to use the space");
    expect(usualTermLine({ type: "custom", note: "Coffee for every runner" })).toBe("Coffee for every runner");
    expect(usualTermLines(null)).toEqual([]);
  });

  it("keeps one line per term, in the list's order", () => {
    const parsed = usualTermsInputSchema.parse({
      terms: [
        { type: "commission_per_ticket", percentage: "12" },
        { type: "space_fee", amount: "30", unit: "person" },
        { type: "space_fee", amount: "99", unit: "hour" },
      ],
      askMeFirst: true,
    });
    expect(parsed.terms.map((term) => term.type)).toEqual(["space_fee", "commission_per_ticket"]);
    expect(parsed.terms[0]).toMatchObject({ amount: 30, unit: "person", currency: "EUR" });
    expect(parsed.askMeFirst).toBe(true);
    expect(usualTermsInputSchema.safeParse({ terms: [{ type: "nonsense" }] }).success).toBe(false);
  });
});
