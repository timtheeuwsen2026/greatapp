/**
 * Great's fee on a paid venue slot (Tim, point 122.1).
 *
 * The participant pays the great price and nothing on top. Great's fee comes
 * out of that price, the venue receives the rest, and Stripe's own cost comes
 * out of Great's fee. Each venue has a fee setting in admin; a venue without
 * one uses the platform default. Three kinds:
 *
 *   - percent: a share of the great price (e.g. 20 %).
 *   - fixed:   one amount per spot (or per booking, see `unit`).
 *   - bands:   an amount by the per-person price. Starting setup: up to 14.99
 *              pays 2, 15 to 30 pays 4, above 30 pays 6.
 *
 * `unit` decides whether a fixed or band fee is charged per person (spot, the
 * default) or once per booking. A percentage is always of what was paid.
 *
 * The fee never exceeds what was paid, so a cheap or pay-what-you-want spot
 * never leaves the venue with less than nothing. A free spot has no fee.
 *
 * Worked out in cents so 3 × 4.00 is 12.00, not 11.999…
 */
import { z } from "zod";

export type SlotFeeType = "percent" | "fixed" | "bands";
export type SlotFeeUnit = "spot" | "booking";

/** A price band: prices up to and including maxPrice pay fee. maxPrice null: everything above. */
export interface SlotFeeBand {
  maxPrice: number | null;
  fee: number;
}

export interface SlotFeeSettings {
  type: SlotFeeType;
  percent: number;
  fixed: number;
  bands: SlotFeeBand[];
  unit: SlotFeeUnit;
}

export const DEFAULT_SLOT_FEE_BANDS: SlotFeeBand[] = [
  { maxPrice: 14.99, fee: 2 },
  { maxPrice: 30, fee: 4 },
  { maxPrice: null, fee: 6 },
];

export const DEFAULT_SLOT_FEE_SETTINGS: SlotFeeSettings = {
  type: "bands",
  percent: 20,
  fixed: 4,
  bands: DEFAULT_SLOT_FEE_BANDS,
  unit: "spot",
};

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const cents = (euros: number): number => Math.round(euros * 100);
const euros = (c: number): number => Math.round(c) / 100;

/** Bands sorted by maxPrice, the open-ended band last. Invalid rows dropped. */
export function normaliseBands(input: unknown): SlotFeeBand[] {
  if (!Array.isArray(input)) return [];
  const rows = input
    .map((row: any) => ({ maxPrice: toNumber(row?.maxPrice), fee: toNumber(row?.fee) }))
    .filter((row): row is SlotFeeBand => row.fee !== null && row.fee >= 0 && (row.maxPrice === null || row.maxPrice >= 0));
  const bounded = rows.filter((r) => r.maxPrice !== null).sort((a, b) => (a.maxPrice as number) - (b.maxPrice as number));
  const open = rows.filter((r) => r.maxPrice === null).slice(0, 1);
  return [...bounded, ...open];
}

/** Platform defaults as stored in platform_settings (strings from decimals), with safe fallbacks. */
export function platformSlotFeeSettings(row: {
  slotFeeType?: unknown;
  slotFeePercent?: unknown;
  slotFeeFixed?: unknown;
  slotFeeBands?: unknown;
  slotFeeUnit?: unknown;
} | null | undefined): SlotFeeSettings {
  const type = row?.slotFeeType;
  const bands = normaliseBands(row?.slotFeeBands);
  return {
    type: type === "percent" || type === "fixed" || type === "bands" ? type : DEFAULT_SLOT_FEE_SETTINGS.type,
    percent: toNumber(row?.slotFeePercent) ?? DEFAULT_SLOT_FEE_SETTINGS.percent,
    fixed: toNumber(row?.slotFeeFixed) ?? DEFAULT_SLOT_FEE_SETTINGS.fixed,
    bands: bands.length > 0 ? bands : DEFAULT_SLOT_FEE_BANDS,
    unit: row?.slotFeeUnit === "booking" ? "booking" : "spot",
  };
}

/**
 * The settings that apply to one venue: its own when set in admin, otherwise
 * the platform default. A venue on bands without its own bands uses the
 * platform bands. The unit is always the platform's.
 */
export function resolveSlotFeeSettings(
  venue: { slotFeeType?: unknown; slotFeePercent?: unknown; slotFeeFixed?: unknown; slotFeeBands?: unknown } | null | undefined,
  platform: SlotFeeSettings,
): SlotFeeSettings {
  const type = venue?.slotFeeType;
  if (type !== "percent" && type !== "fixed" && type !== "bands") return platform;
  const ownBands = normaliseBands(venue?.slotFeeBands);
  return {
    type,
    percent: toNumber(venue?.slotFeePercent) ?? platform.percent,
    fixed: toNumber(venue?.slotFeeFixed) ?? platform.fixed,
    bands: ownBands.length > 0 ? ownBands : platform.bands,
    unit: platform.unit,
  };
}

/** The band fee for one per-person price. */
export function bandFeeFor(pricePerSpot: number, bands: SlotFeeBand[]): number {
  const list = normaliseBands(bands);
  const priceC = cents(pricePerSpot);
  for (const band of list) {
    if (band.maxPrice === null || priceC <= cents(band.maxPrice)) return band.fee;
  }
  return list.length > 0 ? list[list.length - 1].fee : 0;
}

export interface SlotFee {
  /** What the participant paid for the spots (great price × spots, or what they chose to pay). */
  gross: number;
  /** Great's fee. */
  fee: number;
  /** What the venue receives. */
  venueAmount: number;
  /**
   * Short label stored on the booking, e.g. "bands 4.00/spot" or "percent 20%".
   * "capped" at the end when the fee was cut to what was paid, e.g. "bands
   * 2.00/booking capped" for €1 of pay what you want.
   */
  rule: string;
}

/**
 * The rule of a fee cut to what was paid, so admin reads why it is less than
 * the rule says. Kept within the 80 characters the booking column holds.
 */
export function cappedSlotFeeRule(rule: string): string {
  return / capped$/.test(rule) ? rule : `${rule.slice(0, 73)} capped`;
}

/**
 * What a booking of `spots` people at `pricePerSpot` each costs, in cents,
 * rounded once as the checkout charges it. Pay what you want shared by
 * several people can be 0.333… each: €1.00 for three is 100 cents, not 3 × 33.
 */
export function slotGrossCents(pricePerSpot: number, spots: number): number {
  const n = Math.max(0, Math.floor(Number(spots) || 0));
  return Math.max(0, Math.round((Number(pricePerSpot) || 0) * n * 100));
}

/**
 * The fee on one booking of `spots` people at `pricePerSpot` each (the great
 * price, or for pay what you want the amount paid per person).
 */
export function slotFeeFor(pricePerSpot: number, spots: number, settings: SlotFeeSettings): SlotFee {
  const n = Math.max(0, Math.floor(Number(spots) || 0));
  const priceC = Math.max(0, cents(Number(pricePerSpot) || 0));
  const grossC = slotGrossCents(pricePerSpot, n);
  if (grossC === 0) return { gross: 0, fee: 0, venueAmount: 0, rule: "free" };

  let feeC: number;
  let rule: string;
  if (settings.type === "percent") {
    feeC = Math.round((grossC * settings.percent) / 100);
    rule = `percent ${settings.percent}%`;
  } else {
    const each = settings.type === "fixed" ? settings.fixed : bandFeeFor(priceC / 100, settings.bands);
    const eachC = Math.max(0, cents(each));
    feeC = settings.unit === "booking" ? eachC : eachC * n;
    rule = `${settings.type} ${euros(eachC).toFixed(2)}/${settings.unit}`;
  }
  feeC = Math.max(0, feeC);
  if (feeC > grossC) {
    feeC = grossC;
    rule = cappedSlotFeeRule(rule);
  }
  return { gross: euros(grossC), fee: euros(feeC), venueAmount: euros(grossC - feeC), rule };
}

/** Admin input for a venue's own fee (type null: back to the platform default). */
export const venueSlotFeeInputSchema = z
  .object({
    type: z.enum(["percent", "fixed", "bands"]).nullable(),
    percent: z.coerce.number().min(0).max(100).nullable().optional(),
    fixed: z.coerce.number().min(0).max(10000).nullable().optional(),
    bands: z
      .array(z.object({ maxPrice: z.coerce.number().min(0).nullable(), fee: z.coerce.number().min(0).max(10000) }))
      .nullable()
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === "percent" && (value.percent === null || value.percent === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["percent"], message: "Fill in the percentage." });
    }
    if (value.type === "fixed" && (value.fixed === null || value.fixed === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fixed"], message: "Fill in the amount per spot." });
    }
    if (value.bands && value.bands.length > 0) {
      const open = value.bands.filter((b) => b.maxPrice === null).length;
      if (open > 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["bands"], message: "Only one band can be open-ended." });
    }
  });

/** Admin input for the platform default. */
export const platformSlotFeeInputSchema = z.object({
  type: z.enum(["percent", "fixed", "bands"]),
  percent: z.coerce.number().min(0).max(100),
  fixed: z.coerce.number().min(0).max(10000),
  bands: z
    .array(z.object({ maxPrice: z.coerce.number().min(0).nullable(), fee: z.coerce.number().min(0).max(10000) }))
    .min(1)
    .refine((rows) => rows.filter((b) => b.maxPrice === null).length <= 1, "Only one band can be open-ended."),
  unit: z.enum(["spot", "booking"]),
});
