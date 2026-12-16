import { describe, expect, it } from "vitest";
import { isPaidTicketWithoutPrice, paidTicketPriceProblems, priceChecklistDone, PAID_TICKET_PRICE_MESSAGE } from "./paidTicketPrice";

describe("a Paid ticket needs a price above 0 (Tim, 14 Dec)", () => {
  it("flags a Paid ticket at 0, blank or missing, also when the format is not set", () => {
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed", pricePerPerson: 0 })).toBe(true);
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed", pricePerPerson: "" })).toBe(true);
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed" })).toBe(true);
    expect(isPaidTicketWithoutPrice({ pricePerPerson: "0.00" })).toBe(true);
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed", pricePerPerson: -5 })).toBe(true);
  });

  it("lets a priced Paid ticket, Free and Pay what you want through", () => {
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed", pricePerPerson: 0.5 })).toBe(false);
    expect(isPaidTicketWithoutPrice({ pricingMode: "fixed", pricePerPerson: "12" })).toBe(false);
    expect(isPaidTicketWithoutPrice({ pricingMode: "free_rsvp", pricePerPerson: 0 })).toBe(false);
    expect(isPaidTicketWithoutPrice({ pricingMode: "pwyw", pricePerPerson: 0, minPrice: 0 } as any)).toBe(false);
    expect(isPaidTicketWithoutPrice(null)).toBe(false);
  });

  it("says the plain message for one ticket and names the ticket when there are several", () => {
    expect(paidTicketPriceProblems([{ ticketName: "General", pricingMode: "fixed", pricePerPerson: 0 }]))
      .toEqual([PAID_TICKET_PRICE_MESSAGE]);
    expect(paidTicketPriceProblems([
      { ticketName: "Early bird", pricingMode: "fixed", pricePerPerson: 0 },
      { ticketName: "RSVP", pricingMode: "free_rsvp", pricePerPerson: 0 },
      { ticketName: "Door", pricingMode: "fixed", pricePerPerson: 15 },
    ])).toEqual(["Early bird: a paid ticket needs a price above 0, or choose Free"]);
    expect(paidTicketPriceProblems([])).toEqual([]);
    expect(paidTicketPriceProblems(undefined)).toEqual([]);
  });
});

describe("the publish checklist's Price Per Person tick", () => {
  it("is not ticked while a Paid ticket is still at 0", () => {
    expect(priceChecklistDone(0, [{ pricingMode: "fixed", pricePerPerson: 0 }])).toBe(false);
    expect(priceChecklistDone(25, [{ pricingMode: "fixed", pricePerPerson: 25 }, { pricingMode: "fixed", pricePerPerson: 0 }])).toBe(false);
  });

  it("is ticked for a priced Paid ticket, a Free ticket, and a free event with no ticket rows", () => {
    expect(priceChecklistDone(25, [{ pricingMode: "fixed", pricePerPerson: 25 }])).toBe(true);
    expect(priceChecklistDone(0, [{ pricingMode: "free_rsvp", pricePerPerson: 0 }])).toBe(true);
    expect(priceChecklistDone("0", [])).toBe(true);
  });

  it("is not ticked while no price is set at all", () => {
    expect(priceChecklistDone(undefined, [])).toBe(false);
    expect(priceChecklistDone(null, undefined)).toBe(false);
    expect(priceChecklistDone("abc", [])).toBe(false);
  });
});
