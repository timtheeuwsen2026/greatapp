import { describe, expect, it } from "vitest";
import { isPaidTicketWithoutPrice, paidTicketPriceProblems, PAID_TICKET_PRICE_MESSAGE } from "./paidTicketPrice";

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
