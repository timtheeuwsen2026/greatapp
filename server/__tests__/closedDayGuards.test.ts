import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import { startOfUtcDay } from "../ical";

/**
 * Every way of closing a day checks the people booked on the venue's slots
 * that day (122.4), not only a new block: stretching a block, and a deal the
 * venue accepts, answer 409 with the people until the venue confirms, then
 * refund them and go on. A deal the organiser accepts (the venue is not
 * there) cancels nobody and tells the venue which booked times clash.
 */

const BOOKED = { status: 409, body: { code: "slot_has_bookings", message: "People are booked", people: 1, affected: [{ day: "2026-12-31" }] } };

describe("changing a block (PUT /api/venues/availability/:id)", () => {
  function setup(block: Record<string, unknown>, guardAnswer: any = null) {
    const storage = {
      getVenueAvailabilityById: vi.fn(async () => ({ id: "block-1", venueId: "reboot", ...block })),
      getVenue: vi.fn(async () => ({ id: "reboot", createdBy: "rosa" })),
      updateVenueAvailability: vi.fn(async (_id: string, data: any) => ({ id: "block-1", ...data })),
    };
    const blockDaysGuard = vi.fn(async () => guardAnswer);
    const route = routeFunction("/api/venues/availability/:id", {
      storage, blockDaysGuard, z, startOfUtcDay, checkIsAdmin: async () => false,
    }, "put");
    return { storage, blockDaysGuard, route };
  }
  const request = (body: Record<string, unknown>) => ({ params: { id: "block-1" }, user: { claims: { sub: "rosa" } }, body });
  const CLOSED_24 = { status: "blocked", startDate: new Date("2026-12-24T00:00:00Z"), endDate: new Date("2026-12-24T00:00:00Z") };

  it("asks about the people on the days a block is stretched over, and changes nothing until confirmed", async () => {
    const { storage, blockDaysGuard, route } = setup(CLOSED_24, BOOKED);
    const res = routeResponse();
    await route(request({ endDate: "2026-12-31" }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: "slot_has_bookings", people: 1 });
    expect(storage.updateVenueAvailability).not.toHaveBeenCalled();
    expect(blockDaysGuard).toHaveBeenCalledWith(
      "reboot", CLOSED_24.startDate, new Date("2026-12-31T00:00:00Z"), "rosa", false,
      { alreadyClosed: expect.objectContaining({ startDate: CLOSED_24.startDate, endDate: CLOSED_24.endDate }) },
    );
  });

  it("refunds them when the venue confirms, then saves the block", async () => {
    const { storage, blockDaysGuard, route } = setup(CLOSED_24, null);
    const res = routeResponse();
    await route(request({ endDate: "2026-12-31", cancelBookings: true }), res);
    expect(blockDaysGuard.mock.calls[0][4]).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(storage.updateVenueAvailability).toHaveBeenCalledWith("block-1", { endDate: new Date("2026-12-31T00:00:00Z") });
  });

  it("asks about every day when an open block becomes a closed one", async () => {
    const { blockDaysGuard, route } = setup({ ...CLOSED_24, status: "available" }, BOOKED);
    const res = routeResponse();
    await route(request({ status: "blocked" }), res);
    expect(res.statusCode).toBe(409);
    expect(blockDaysGuard.mock.calls[0][5]).toEqual({ alreadyClosed: null });
  });

  it("does not ask when only the note changes, or the block opens the days", async () => {
    const { storage, blockDaysGuard, route } = setup(CLOSED_24, BOOKED);
    await route(request({ notes: "Painting" }), routeResponse());
    await route(request({ status: "available", endDate: "2026-12-31" }), routeResponse());
    expect(blockDaysGuard).not.toHaveBeenCalled();
    expect(storage.updateVenueAvailability).toHaveBeenCalledTimes(2);
  });
});

describe("the venue accepts a deal (POST /api/venue/offers/:experienceId/accept)", () => {
  const EXPERIENCE = { id: "exp-1", title: "Deltaman", linkedVenueId: "raro", creatorId: "org", status: "pending_approval",
    startDate: new Date("2026-12-31T12:00:00Z"), endDate: null };
  function setup(guardAnswer: any) {
    const storage = {
      getExperience: vi.fn(async () => EXPERIENCE),
      getVenuesByCreator: vi.fn(async () => [{ id: "raro" }]),
      getVenueContractByExperience: vi.fn(async () => ({ id: "contract-1", model: "revenue_share", status: "pending" })),
      acceptVenueContract: vi.fn(async () => ({ id: "contract-1", status: "accepted" })),
      updateExperience: vi.fn(async () => ({})),
      updateExperienceStatus: vi.fn(async () => ({})),
    };
    const blockDaysGuard = vi.fn(async () => guardAnswer);
    const blockVenueDatesForExperience = vi.fn(async () => undefined);
    const route = routeFunction("/api/venue/offers/:experienceId/accept", {
      storage,
      blockDaysGuard,
      blockVenueDatesForExperience,
      resolveMvgActivationBlock: async () => null,
      findVenueDateConflicts: async () => [],
      getExperienceUpdatesFromAcceptedContract: () => ({}),
      notifyCreatorEventPublished: async () => undefined,
      notifyOrganiserOfVenueAnswer: async () => undefined,
    }, "post");
    return { storage, blockDaysGuard, blockVenueDatesForExperience, route };
  }
  const request = (body: Record<string, unknown> = {}) => ({ params: { experienceId: "exp-1" }, user: { claims: { sub: "rosa" } }, body });

  it("shows the people booked on its days first, and accepts nothing", async () => {
    const { storage, blockDaysGuard, blockVenueDatesForExperience, route } = setup(BOOKED);
    const res = routeResponse();
    await route(request(), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: "slot_has_bookings" });
    expect(blockDaysGuard).toHaveBeenCalledWith("raro", EXPERIENCE.startDate, EXPERIENCE.startDate, "rosa", false, { message: expect.stringContaining("Accepting it cancels their bookings") });
    expect(storage.acceptVenueContract).not.toHaveBeenCalled();
    expect(blockVenueDatesForExperience).not.toHaveBeenCalled();
  });

  it("refunds them once the venue confirms, then accepts and blocks the dates", async () => {
    const { storage, blockDaysGuard, blockVenueDatesForExperience, route } = setup(null);
    const res = routeResponse();
    await route(request({ cancelBookings: true }), res);
    expect(blockDaysGuard.mock.calls[0][4]).toBe(true);
    expect(res.body).toMatchObject({ success: true });
    expect(storage.acceptVenueContract).toHaveBeenCalledWith("exp-1", "raro");
    expect(blockVenueDatesForExperience).toHaveBeenCalled();
  });
});

describe("the organiser accepts a venue's offer (POST /api/creator/venue-offers/:offerId/accept)", () => {
  it("blocks the dates, cancels nobody, and tells the venue which booked times clash", async () => {
    const experience = { id: "exp-1", title: "Deltaman", creatorId: "org", startDate: new Date("2026-12-31T12:00:00Z"), endDate: null };
    const storage = {
      getVenueOffer: vi.fn(async () => ({ id: "offer-1", status: "pending", experienceId: "exp-1", venueId: "raro", model: "revenue_share", terms: {} })),
      getExperience: vi.fn(async () => experience),
      getVenueContractByExperience: vi.fn(async () => null),
      getVenue: vi.fn(async () => ({ id: "raro", location: "Carrer 1" })),
      updateExperience: vi.fn(async () => ({})),
      updateVenueOfferStatus: vi.fn(async () => ({ id: "offer-1", status: "accepted" })),
      getVenueOffersForExperience: vi.fn(async () => []),
    };
    const tellVenueOfBookedClosedDays = vi.fn(async () => 1);
    const blockVenueDatesForExperience = vi.fn(async () => undefined);
    const route = routeFunction("/api/creator/venue-offers/:offerId/accept", {
      storage,
      tellVenueOfBookedClosedDays,
      blockVenueDatesForExperience,
      resolveMvgActivationBlock: async () => null,
      findVenueDateConflicts: async () => [],
      notifyVenueOwnerOfBidResolution: () => undefined,
    }, "post");
    const res = routeResponse();
    await route({ params: { offerId: "offer-1" }, user: { claims: { sub: "org" } }, body: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(blockVenueDatesForExperience).toHaveBeenCalled();
    expect(tellVenueOfBookedClosedDays).toHaveBeenCalledWith(
      "raro",
      [{ startDate: experience.startDate, endDate: experience.startDate }],
      { key: "deal-exp-1", line: "Your deal for Deltaman closed this day." },
    );
  });
});
