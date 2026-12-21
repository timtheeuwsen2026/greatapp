import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLOT_FEE_SETTINGS,
  bandFeeFor,
  platformSlotFeeInputSchema,
  platformSlotFeeSettings,
  resolveSlotFeeSettings,
  slotFeeFor,
  venueSlotFeeInputSchema,
} from "./slotFees";

const bands = DEFAULT_SLOT_FEE_SETTINGS;

describe("slot fee, Tim's examples (122.1, 122.11)", () => {
  it("€20 slot: fee €4, venue €16", () => {
    expect(slotFeeFor(20, 1, bands)).toMatchObject({ gross: 20, fee: 4, venueAmount: 16 });
  });
  it("€10 slot: fee €2, venue €8", () => {
    expect(slotFeeFor(10, 1, bands)).toMatchObject({ fee: 2, venueAmount: 8 });
  });
  it("€35 slot: fee €6, venue €29", () => {
    expect(slotFeeFor(35, 1, bands)).toMatchObject({ fee: 6, venueAmount: 29 });
  });
  it("venue switched to 20%: €20 slot gives €4 and €16", () => {
    const venue = resolveSlotFeeSettings({ slotFeeType: "percent", slotFeePercent: "20.00" }, bands);
    expect(slotFeeFor(20, 1, venue)).toMatchObject({ fee: 4, venueAmount: 16 });
  });
});

describe("bands", () => {
  it("band edges: 14.99, 15, 30, 30.01", () => {
    expect(bandFeeFor(14.99, bands.bands)).toBe(2);
    expect(bandFeeFor(15, bands.bands)).toBe(4);
    expect(bandFeeFor(30, bands.bands)).toBe(4);
    expect(bandFeeFor(30.01, bands.bands)).toBe(6);
  });
  it("unsorted bands still pick the right one", () => {
    expect(bandFeeFor(12, [{ maxPrice: null, fee: 6 }, { maxPrice: 30, fee: 4 }, { maxPrice: 14.99, fee: 2 }])).toBe(2);
  });
});

describe("per spot and per booking", () => {
  it("three people at €20 pay €12 fee per spot", () => {
    expect(slotFeeFor(20, 3, bands)).toMatchObject({ gross: 60, fee: 12, venueAmount: 48, rule: "bands 4.00/spot" });
  });
  it("per booking: one €4 fee for three people", () => {
    expect(slotFeeFor(20, 3, { ...bands, unit: "booking" })).toMatchObject({ fee: 4, venueAmount: 56 });
  });
  it("percent is always of what was paid", () => {
    expect(slotFeeFor(19.99, 3, { ...bands, type: "percent", percent: 15 })).toMatchObject({ gross: 59.97, fee: 9, venueAmount: 50.97 });
  });
});

describe("never more than paid", () => {
  it("free spot: no fee", () => {
    expect(slotFeeFor(0, 2, bands)).toMatchObject({ gross: 0, fee: 0, venueAmount: 0, rule: "free" });
  });
  it("pay what you want €1: the €2 band fee is capped at €1", () => {
    expect(slotFeeFor(1, 1, bands)).toMatchObject({ fee: 1, venueAmount: 0 });
  });
  it("a capped fee says so in its rule; a fee within the price does not", () => {
    expect(slotFeeFor(1, 1, bands).rule).toBe("bands 2.00/spot capped");
    expect(slotFeeFor(1 / 3, 3, { ...bands, unit: "booking" }).rule).toBe("bands 2.00/booking capped");
    expect(slotFeeFor(3, 2, { ...bands, type: "fixed", fixed: 5 }).rule).toBe("fixed 5.00/spot capped");
    expect(slotFeeFor(2, 1, bands).rule).toBe("bands 2.00/spot");
  });
  it("pay what you want, three people pay €1.00 together, €2 per booking: the fee is the whole €1.00", () => {
    expect(slotFeeFor(1 / 3, 3, { ...bands, unit: "booking" })).toMatchObject({ gross: 1, fee: 1, venueAmount: 0 });
    expect(slotFeeFor(0.3333, 3, { ...bands, unit: "booking" })).toMatchObject({ gross: 1, fee: 1, venueAmount: 0 });
  });
  it("a percentage of €1.00 shared by three is of the €1.00", () => {
    expect(slotFeeFor(1 / 3, 3, { ...bands, type: "percent", percent: 50 })).toMatchObject({ gross: 1, fee: 0.5, venueAmount: 0.5 });
  });
  it("fixed fee higher than the price is capped", () => {
    expect(slotFeeFor(3, 2, { ...bands, type: "fixed", fixed: 5 })).toMatchObject({ gross: 6, fee: 6, venueAmount: 0 });
  });
});

describe("settings", () => {
  it("a venue without its own setting uses the platform default", () => {
    expect(resolveSlotFeeSettings({ slotFeeType: null }, bands)).toBe(bands);
  });
  it("a venue on bands without its own bands uses the platform bands", () => {
    const s = resolveSlotFeeSettings({ slotFeeType: "bands", slotFeeBands: null }, bands);
    expect(s.bands).toEqual(bands.bands);
  });
  it("platform row from the database (decimal strings)", () => {
    const s = platformSlotFeeSettings({ slotFeeType: "fixed", slotFeePercent: "20.00", slotFeeFixed: "3.50", slotFeeBands: [], slotFeeUnit: "booking" });
    expect(s).toMatchObject({ type: "fixed", fixed: 3.5, unit: "booking" });
    expect(s.bands.length).toBe(3);
  });
  it("missing platform row falls back to the starting setup", () => {
    expect(platformSlotFeeSettings(null)).toEqual(DEFAULT_SLOT_FEE_SETTINGS);
  });
  it("admin input: percent needs a number, one open band at most", () => {
    expect(venueSlotFeeInputSchema.safeParse({ type: "percent", percent: null }).success).toBe(false);
    expect(venueSlotFeeInputSchema.safeParse({ type: "percent", percent: 20 }).success).toBe(true);
    expect(venueSlotFeeInputSchema.safeParse({ type: "bands", bands: [{ maxPrice: null, fee: 2 }, { maxPrice: null, fee: 3 }] }).success).toBe(false);
    expect(venueSlotFeeInputSchema.safeParse({ type: null }).success).toBe(true);
  });
  it("admin input: an empty field is refused, not taken as 0", () => {
    const refused = (input: unknown) => {
      const parsed = venueSlotFeeInputSchema.safeParse(input);
      return parsed.success ? null : parsed.error.issues[0].message;
    };
    expect(refused({ type: "percent", percent: "" })).toBe("Fill in the percentage.");
    expect(refused({ type: "fixed", fixed: " " })).toBe("Fill in the amount per spot.");
    expect(refused({ type: "bands", bands: [{ maxPrice: "", fee: 2 }, { maxPrice: null, fee: 6 }] })).toBe("Fill in the price each band goes up to.");
    expect(refused({ type: "bands", bands: [{ maxPrice: 15, fee: "" }, { maxPrice: null, fee: 6 }] })).toBe("Fill in the fee of every band.");
    expect(platformSlotFeeInputSchema.safeParse({ ...DEFAULT_SLOT_FEE_SETTINGS, percent: "" }).success).toBe(false);
    // Numbers typed as text still count.
    expect(venueSlotFeeInputSchema.safeParse({ type: "percent", percent: "12.5" })).toMatchObject({ success: true, data: { percent: 12.5 } });
  });
  it("admin input: each band goes up to a higher price than the one before", () => {
    const twice = [{ maxPrice: 15, fee: 2 }, { maxPrice: 15, fee: 4 }, { maxPrice: null, fee: 6 }];
    const venue = venueSlotFeeInputSchema.safeParse({ type: "bands", bands: twice });
    expect(venue.success).toBe(false);
    expect(venue.error?.issues[0].message).toBe("Each band must go up to a higher price than the one before.");
    expect(platformSlotFeeInputSchema.safeParse({ ...DEFAULT_SLOT_FEE_SETTINGS, bands: twice }).success).toBe(false);
    expect(platformSlotFeeInputSchema.safeParse({ ...DEFAULT_SLOT_FEE_SETTINGS, bands: [] }).success).toBe(false);
    // Out of order is fine: the bands are sorted when saved.
    expect(venueSlotFeeInputSchema.safeParse({ type: "bands", bands: [{ maxPrice: null, fee: 6 }, { maxPrice: 30, fee: 4 }, { maxPrice: 15, fee: 2 }] }).success).toBe(true);
  });
});

describe("the fee forms' messages", () => {
  it("says the limit in plain words", async () => {
    const { platformSlotFeeInputSchema } = await import("./slotFees");
    const result = platformSlotFeeInputSchema.safeParse({ type: "percent", percent: 150 });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe("Use a number up to 100.");
  });
});
