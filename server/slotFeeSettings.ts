import type { Express } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { platformSettings, venues } from "@shared/schema";
import {
  cappedSlotFeeRule,
  normaliseBands,
  platformSlotFeeInputSchema,
  platformSlotFeeSettings,
  resolveSlotFeeSettings,
  slotFeeFor,
  slotGrossCents,
  venueSlotFeeInputSchema,
  type SlotFee,
  type SlotFeeBand,
  type SlotFeeSettings,
  type SlotFeeType,
} from "@shared/slotFees";

/**
 * Great's fee on venue slots (Tim, 122.1 and 122.8), on the server.
 *
 * The rule itself is @shared/slotFees. This module reads the settings it
 * needs (the platform default, a venue's own), works out the fee of one slot
 * booking at checkout, stamps it on the payment and reads it back, and serves
 * the admin screens that edit the settings. Events and trips keep their
 * percentage and never come here.
 */

/** A venue's own setting as stored; type null means the platform default. */
export type VenueSlotFeeOwn = {
  type: SlotFeeType | null;
  percent: number | null;
  fixed: number | null;
  bands: SlotFeeBand[] | null;
};

const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The platform default, from platform_settings (safe defaults when the row is missing). */
export async function platformSlotFees(): Promise<SlotFeeSettings> {
  const [row] = await db
    .select({
      slotFeeType: platformSettings.slotFeeType,
      slotFeePercent: platformSettings.slotFeePercent,
      slotFeeFixed: platformSettings.slotFeeFixed,
      slotFeeBands: platformSettings.slotFeeBands,
      slotFeeUnit: platformSettings.slotFeeUnit,
    })
    .from(platformSettings)
    .limit(1);
  return platformSlotFeeSettings(row);
}

/** A venue's own fee columns, or null when the venue does not exist. */
async function venueFeeRow(venueId: string) {
  const [row] = await db
    .select({
      id: venues.id,
      name: venues.name,
      slotFeeType: venues.slotFeeType,
      slotFeePercent: venues.slotFeePercent,
      slotFeeFixed: venues.slotFeeFixed,
      slotFeeBands: venues.slotFeeBands,
    })
    .from(venues)
    .where(eq(venues.id, venueId))
    .limit(1);
  return row ?? null;
}

export function venueOwnSlotFee(row: {
  slotFeeType?: unknown; slotFeePercent?: unknown; slotFeeFixed?: unknown; slotFeeBands?: unknown;
} | null | undefined): VenueSlotFeeOwn {
  const type = row?.slotFeeType;
  const bands = normaliseBands(row?.slotFeeBands);
  return {
    type: type === "percent" || type === "fixed" || type === "bands" ? type : null,
    percent: numberOrNull(row?.slotFeePercent),
    fixed: numberOrNull(row?.slotFeeFixed),
    bands: bands.length ? bands : null,
  };
}

/** The settings that apply to one venue's slots: its own, else the platform default. */
export async function venueSlotFees(venueId: string): Promise<SlotFeeSettings> {
  const [platform, row] = await Promise.all([platformSlotFees(), venueFeeRow(venueId)]);
  return resolveSlotFeeSettings(row, platform);
}

/**
 * Great's fee on one slot booking: `spots` people at `pricePerSpot` each (the
 * great price, or for pay what you want what was paid per person). Add-ons
 * from the venue's catalog are not part of it: the venue is paid those whole.
 */
export async function slotBookingFee(
  venueId: string,
  pricePerSpot: number,
  spots: number,
  settingsOf: (venueId: string) => Promise<SlotFeeSettings> = venueSlotFees,
): Promise<SlotFee> {
  return slotFeeFor(pricePerSpot, spots, await settingsOf(venueId));
}

/** Stamped on the PaymentIntent, so the booking records the fee the payment was made under. */
export function slotFeeMetadata(fee: SlotFee | null | undefined): Record<string, string> {
  if (!fee) return {};
  return { slotFeeAmount: fee.fee.toFixed(2), slotFeeRule: fee.rule.slice(0, 80) };
}

/** The fee stamped on a PaymentIntent, or null when there is none (an event, an older payment). */
export function slotFeeFromMetadata(metadata: Record<string, string> | null | undefined): { fee: number; rule: string } | null {
  const raw = metadata?.slotFeeAmount;
  if (raw === undefined || raw === null || raw === "") return null;
  const fee = Number(raw);
  if (!Number.isFinite(fee) || fee < 0) return null;
  return { fee: Math.round(fee * 100) / 100, rule: String(metadata?.slotFeeRule || "fixed").slice(0, 80) };
}

/**
 * The fee to write on a slot booking. The one stamped on its payment when
 * there is one (never more than the ticket money), else worked out now.
 */
export async function slotFeeForBooking(
  input: {
    venueId: string;
    pricePerSpot: number;
    spots: number;
    metadata?: Record<string, string> | null;
  },
  settingsOf: (venueId: string) => Promise<SlotFeeSettings> = venueSlotFees,
): Promise<{ platformFeeAmount: string; platformFeeRule: string }> {
  const stamped = slotFeeFromMetadata(input.metadata);
  const grossCents = slotGrossCents(input.pricePerSpot, input.spots);
  if (stamped) {
    const stampedCents = Math.round(stamped.fee * 100);
    const feeCents = Math.min(stampedCents, grossCents);
    const rule = feeCents < stampedCents ? cappedSlotFeeRule(stamped.rule) : stamped.rule;
    return { platformFeeAmount: (feeCents / 100).toFixed(2), platformFeeRule: rule };
  }
  const fee = slotFeeFor(input.pricePerSpot, input.spots, await settingsOf(input.venueId));
  return { platformFeeAmount: fee.fee.toFixed(2), platformFeeRule: fee.rule };
}

// ── Admin ───────────────────────────────────────────────────────────────────

/** A plain example of a setting, as the admin screen shows it: "A €20 slot: fee €4, venue gets €16". */
export function slotFeeExample(settings: SlotFeeSettings, price = 20): string {
  const fee = slotFeeFor(price, 1, settings);
  const euro = (value: number) => `€${Number.isInteger(value) ? value : value.toFixed(2)}`;
  return `A ${euro(price)} slot: fee ${euro(fee.fee)}, venue gets ${euro(fee.venueAmount)}`;
}

export function registerSlotFeeAdminRoutes(
  app: Express,
  deps: { isAuthenticated: any; isAdmin: (req: any) => Promise<boolean> },
) {
  /** The platform default for venue slots. */
  app.get("/api/admin/slot-fees", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const platform = await platformSlotFees();
      res.json({ platform, example: slotFeeExample(platform) });
    } catch (error) {
      console.error("Error reading the slot fee:", error);
      res.status(500).json({ message: "Could not load Great's fee on slots" });
    }
  });

  /** Change the platform default. Only bookings made from now on use it. */
  app.put("/api/admin/slot-fees", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const parsed = platformSlotFeeInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the fee" });
      const input = parsed.data;
      // The form sends only the chosen type's amount: the others keep what was saved.
      const saved = await platformSlotFees();
      const bands = input.bands ? normaliseBands(input.bands) : saved.bands;
      if (!bands.length) return res.status(400).json({ message: "Add at least one price band." });
      const values = {
        slotFeeType: input.type,
        slotFeePercent: (input.percent ?? saved.percent).toFixed(2),
        slotFeeFixed: (input.fixed ?? saved.fixed).toFixed(2),
        slotFeeBands: bands,
        slotFeeUnit: input.unit ?? saved.unit,
        updatedAt: new Date(),
      };
      const [existing] = await db.select({ id: platformSettings.id }).from(platformSettings).limit(1);
      if (existing) {
        await db.update(platformSettings).set(values).where(eq(platformSettings.id, existing.id));
      } else {
        await db.insert(platformSettings).values({ id: "platform_settings", ...values } as any);
      }
      const platform = await platformSlotFees();
      res.json({ platform, example: slotFeeExample(platform) });
    } catch (error) {
      console.error("Error saving the slot fee:", error);
      res.status(500).json({ message: "Could not save Great's fee on slots" });
    }
  });

  /** One venue's fee on its slots: its own setting, the platform default, and what applies. */
  app.get("/api/admin/venues/:id/slot-fee", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const row = await venueFeeRow(req.params.id);
      if (!row) return res.status(404).json({ message: "Venue not found" });
      const platform = await platformSlotFees();
      const resolved = resolveSlotFeeSettings(row, platform);
      res.json({ venueId: row.id, name: row.name, own: venueOwnSlotFee(row), platform, resolved, example: slotFeeExample(resolved) });
    } catch (error) {
      console.error("Error reading a venue's slot fee:", error);
      res.status(500).json({ message: "Could not load this venue's fee" });
    }
  });

  /**
   * Set a venue's own fee, or (type null) put it back on the platform default.
   * Only bookings made from now on use it: a booking keeps the fee written on
   * it at checkout.
   */
  app.put("/api/admin/venues/:id/slot-fee", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const parsed = venueSlotFeeInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the fee" });
      const input = parsed.data;
      const row = await venueFeeRow(req.params.id);
      if (!row) return res.status(404).json({ message: "Venue not found" });
      const bands = normaliseBands(input.bands ?? []);
      if (input.type === "bands" && !bands.length && input.bands && input.bands.length) {
        return res.status(400).json({ message: "Check the price bands." });
      }
      const values = input.type === null
        ? { slotFeeType: null, slotFeePercent: null, slotFeeFixed: null, slotFeeBands: null }
        : {
          slotFeeType: input.type,
          slotFeePercent: input.type === "percent" && input.percent != null ? input.percent.toFixed(2) : null,
          slotFeeFixed: input.type === "fixed" && input.fixed != null ? input.fixed.toFixed(2) : null,
          // Bands left empty: the platform bands apply.
          slotFeeBands: input.type === "bands" && bands.length ? bands : null,
        };
      await db.update(venues).set({ ...values, updatedAt: new Date() } as any).where(eq(venues.id, row.id));
      const updated = await venueFeeRow(row.id);
      const platform = await platformSlotFees();
      const resolved = resolveSlotFeeSettings(updated, platform);
      res.json({ venueId: row.id, name: row.name, own: venueOwnSlotFee(updated), platform, resolved, example: slotFeeExample(resolved) });
    } catch (error) {
      console.error("Error saving a venue's slot fee:", error);
      res.status(500).json({ message: "Could not save this venue's fee" });
    }
  });
}
