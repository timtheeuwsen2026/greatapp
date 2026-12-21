import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, readableError } from "@/lib/queryClient";
import {
  DEFAULT_SLOT_FEE_SETTINGS,
  normaliseBands,
  slotFeeFor,
  type SlotFeeBand,
  type SlotFeeSettings,
  type SlotFeeType,
  type SlotFeeUnit,
} from "@shared/slotFees";

/**
 * Great's fee on venue slots, set in admin (Tim, 122.1): the platform default,
 * and a venue's own setting. The fee comes out of the great price; the
 * participant pays nothing on top. Only bookings made after a change use it:
 * each booking keeps the fee written on it at checkout. Events and trips keep
 * their percentage and are not set here.
 */

type VenueFeeOwn = { type: SlotFeeType | null; percent: number | null; fixed: number | null; bands: SlotFeeBand[] | null };
type VenueFeeResponse = { venueId: string; name: string; own: VenueFeeOwn; platform: SlotFeeSettings; resolved: SlotFeeSettings; example: string };

/** One band as typed: "" in maxPrice on the last row means "above". */
type BandRow = { maxPrice: string; fee: string };

const TYPE_LABEL: Record<SlotFeeType, string> = {
  percent: "Percentage",
  fixed: "Fixed",
  bands: "Price bands",
};

const euro = (value: number) => `€${Number.isInteger(value) ? value : value.toFixed(2)}`;

function rowsFromBands(bands: SlotFeeBand[]): BandRow[] {
  const list = normaliseBands(bands);
  const rows = list.map((band) => ({ maxPrice: band.maxPrice === null ? "" : String(band.maxPrice), fee: String(band.fee) }));
  if (!rows.length || rows[rows.length - 1].maxPrice !== "") rows.push({ maxPrice: "", fee: rows.length ? rows[rows.length - 1].fee : "0" });
  return rows;
}

function bandsFromRows(rows: BandRow[]): SlotFeeBand[] {
  return rows.map((row, index) => ({
    maxPrice: index === rows.length - 1 ? null : Number(row.maxPrice),
    fee: Number(row.fee),
  }));
}

/** What is wrong with the typed form, in words; null when it can be saved. */
function formProblem(type: SlotFeeType, percent: string, fixed: string, rows: BandRow[]): string | null {
  const isAmount = (value: string) => value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
  if (type === "percent" && (!isAmount(percent) || Number(percent) > 100)) return "Fill in a percentage from 0 to 100.";
  if (type === "fixed" && !isAmount(fixed)) return "Fill in the amount.";
  if (type === "bands") {
    let previous = -1;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      if (!isAmount(row.fee)) return "Fill in the fee of every band.";
      if (index === rows.length - 1) continue;
      if (!isAmount(row.maxPrice)) return "Fill in the price each band goes up to.";
      if (Number(row.maxPrice) <= previous) return "Each band must go up to a higher price than the one before.";
      previous = Number(row.maxPrice);
    }
  }
  return null;
}

/**
 * What the form sends: the chosen type with its own amount or bands only. The
 * fields of the other types are hidden, so they keep what was saved: an
 * emptied or mistyped hidden field is never saved as 0 nor refused.
 */
function feeBody(type: SlotFeeType, percent: string, fixed: string, rows: BandRow[]) {
  if (type === "percent") return { type, percent: Number(percent) };
  if (type === "fixed") return { type, fixed: Number(fixed) };
  return { type, bands: bandsFromRows(rows) };
}

/**
 * The example line: "A €20 slot: fee €4, venue gets €16", and for two people
 * in one booking, so per spot and per booking read differently. Or why there
 * is no example yet.
 */
function exampleLine(settings: SlotFeeSettings | null, price = 20): string {
  if (!settings) return "Fill in the fee to see an example.";
  const one = slotFeeFor(price, 1, settings);
  const two = slotFeeFor(price, 2, settings);
  return `A ${euro(price)} slot: fee ${euro(one.fee)}, venue gets ${euro(one.venueAmount)}. `
    + `Two people in one booking: fee ${euro(two.fee)}, venue gets ${euro(two.venueAmount)}.`;
}

function BandsEditor({ rows, onChange, idPrefix }: { rows: BandRow[]; onChange: (rows: BandRow[]) => void; idPrefix: string }) {
  const set = (index: number, patch: Partial<BandRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const addBand = () => {
    const bounded = rows.slice(0, -1);
    const lastMax = bounded.length ? Number(bounded[bounded.length - 1].maxPrice) || 0 : 0;
    const open = rows[rows.length - 1];
    onChange([...bounded, { maxPrice: String(lastMax + 10), fee: open?.fee ?? "0" }, open ?? { maxPrice: "", fee: "0" }]);
  };
  const remove = (index: number) => onChange(rows.filter((_, i) => i !== index));
  return (
    <div className="space-y-2" data-testid={`${idPrefix}-bands`}>
      {rows.map((row, index) => {
        const isOpen = index === rows.length - 1;
        const previous = index > 0 ? rows[index - 1].maxPrice : "";
        return (
          <div key={index} className="flex flex-wrap items-center gap-2 text-sm" data-testid={`${idPrefix}-band-${index}`}>
            {isOpen ? (
              <span className="w-40 text-muted-foreground">{previous ? `Above €${previous}` : "Any price"}</span>
            ) : (
              <span className="flex w-40 items-center gap-1">
                <span className="text-muted-foreground">Up to €</span>
                <Input
                  aria-label={`Band ${index + 1} up to`}
                  className="h-8 w-20"
                  type="number"
                  min="0"
                  step="0.01"
                  value={row.maxPrice}
                  onChange={(event) => set(index, { maxPrice: event.target.value })}
                  data-testid={`${idPrefix}-band-max-${index}`}
                />
              </span>
            )}
            <span className="text-muted-foreground">fee €</span>
            <Input
              aria-label={`Band ${index + 1} fee`}
              className="h-8 w-20"
              type="number"
              min="0"
              step="0.01"
              value={row.fee}
              onChange={(event) => set(index, { fee: event.target.value })}
              data-testid={`${idPrefix}-band-fee-${index}`}
            />
            {!isOpen && (
              <Button type="button" size="sm" variant="ghost" aria-label={`Remove band ${index + 1}`} onClick={() => remove(index)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
        );
      })}
      <Button type="button" size="sm" variant="outline" onClick={addBand} data-testid={`${idPrefix}-add-band`}>
        <Plus className="mr-1 h-4 w-4" />Add a band
      </Button>
    </div>
  );
}

/** The type choice, as a row of buttons. "default" only for a venue. */
function TypeChoice<T extends string>({ value, options, onChange, idPrefix }: {
  value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; idPrefix: string;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup">
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          size="sm"
          role="radio"
          aria-checked={value === option.value}
          variant={value === option.value ? "default" : "outline"}
          onClick={() => onChange(option.value)}
          data-testid={`${idPrefix}-type-${option.value}`}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

function unitWord(unit: SlotFeeUnit): string {
  return unit === "booking" ? "booking" : "spot";
}

// ── The platform default (Payments tab) ─────────────────────────────────────

export function AdminSlotFeeDefaults() {
  const { toast } = useToast();
  const cache = useQueryClient();
  const { data, isLoading, isError } = useQuery<{ platform: SlotFeeSettings; example: string }>({ queryKey: ["/api/admin/slot-fees"] });
  const [type, setType] = useState<SlotFeeType>(DEFAULT_SLOT_FEE_SETTINGS.type);
  const [percent, setPercent] = useState(String(DEFAULT_SLOT_FEE_SETTINGS.percent));
  const [fixed, setFixed] = useState(String(DEFAULT_SLOT_FEE_SETTINGS.fixed));
  const [rows, setRows] = useState<BandRow[]>(rowsFromBands(DEFAULT_SLOT_FEE_SETTINGS.bands));
  const [unit, setUnit] = useState<SlotFeeUnit>("spot");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!data?.platform) return;
    setType(data.platform.type);
    setPercent(String(data.platform.percent));
    setFixed(String(data.platform.fixed));
    setRows(rowsFromBands(data.platform.bands));
    setUnit(data.platform.unit);
  }, [data]);

  const problem = formProblem(type, percent, fixed, rows);
  const settings: SlotFeeSettings | null = problem
    ? null
    : { type, percent: Number(percent), fixed: Number(fixed), bands: bandsFromRows(rows), unit };

  const save = useMutation({
    mutationFn: async () => {
      if (problem || !settings) throw new Error(problem || "Check the fee.");
      // The unit is hidden for a percentage, so it keeps what was saved too.
      const body = { ...feeBody(type, percent, fixed, rows), ...(type === "percent" ? {} : { unit }) };
      const response = await apiRequest("PUT", "/api/admin/slot-fees", body);
      return response.json();
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["/api/admin/slot-fees"] });
      await cache.invalidateQueries({ queryKey: ["/api/admin/venues"] });
      toast({ title: "Slot fee saved", description: "New slot bookings use it. Existing bookings keep their fee." });
    },
    onError: (failure: Error) => setError(readableError(failure)),
  });

  return (
    <Card data-testid="admin-slot-fee-defaults">
      <CardHeader>
        <CardTitle>Great's fee on venue slots</CardTitle>
        <CardDescription>
          The default for every venue without its own fee. It comes out of the great price: the participant pays the
          price and nothing on top, the venue receives the rest, and Stripe's cost comes out of Great's fee. Events and
          trips keep their percentage.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : isError ? (
          <p className="text-sm text-red-700">Could not load the slot fee. Reload and try again.</p>
        ) : (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); setError(""); save.mutate(); }}>
            <TypeChoice
              idPrefix="platform-slot-fee"
              value={type}
              onChange={setType}
              options={(["percent", "fixed", "bands"] as SlotFeeType[]).map((value) => ({ value, label: TYPE_LABEL[value] }))}
            />
            {type === "percent" && (
              <div className="flex items-center gap-2 text-sm">
                <Label htmlFor="platform-slot-fee-percent">Percentage of the great price</Label>
                <Input id="platform-slot-fee-percent" className="h-8 w-24" type="number" min="0" max="100" step="0.01"
                  value={percent} onChange={(event) => setPercent(event.target.value)} data-testid="platform-slot-fee-percent" />
                <span>%</span>
              </div>
            )}
            {type === "fixed" && (
              <div className="flex items-center gap-2 text-sm">
                <Label htmlFor="platform-slot-fee-fixed">Amount per {unitWord(unit)}</Label>
                <span>€</span>
                <Input id="platform-slot-fee-fixed" className="h-8 w-24" type="number" min="0" step="0.01"
                  value={fixed} onChange={(event) => setFixed(event.target.value)} data-testid="platform-slot-fee-fixed" />
              </div>
            )}
            {type === "bands" && (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">By the price per person. Starting setup: up to €14.99 pays €2, €15 to €30 pays €4, above €30 pays €6.</p>
                <BandsEditor idPrefix="platform-slot-fee" rows={rows} onChange={setRows} />
              </div>
            )}
            {type !== "percent" && (
              <div className="space-y-1">
                <Label className="text-sm">A fixed or band fee is charged</Label>
                <TypeChoice
                  idPrefix="platform-slot-fee-unit"
                  value={unit}
                  onChange={setUnit}
                  options={[{ value: "spot" as SlotFeeUnit, label: "Per spot (per person)" }, { value: "booking" as SlotFeeUnit, label: "Per booking" }]}
                />
              </div>
            )}
            <p className="rounded-md border border-indigo-200 bg-indigo-50 p-2 text-sm text-indigo-950" data-testid="platform-slot-fee-example">
              {exampleLine(settings)}
            </p>
            {(problem || error) && <p role="alert" className="text-sm text-red-700">{error || problem}</p>}
            <div className="flex justify-end">
              <Button type="submit" disabled={save.isPending || !!problem} data-testid="button-save-platform-slot-fee">
                {save.isPending ? "Saving…" : "Save slot fee"}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ── One venue (Venues tab) ──────────────────────────────────────────────────

/** The venue's setting in a few words, for the venues table. */
export function venueSlotFeeSummary(venue: { slotFeeType?: unknown; slotFeePercent?: unknown; slotFeeFixed?: unknown; slotFeeBands?: unknown }): string {
  if (venue.slotFeeType === "percent") return `${Number(venue.slotFeePercent ?? 0)}%`;
  if (venue.slotFeeType === "fixed") return `${euro(Number(venue.slotFeeFixed ?? 0))} fixed`;
  if (venue.slotFeeType === "bands") return normaliseBands(venue.slotFeeBands).length ? "Own price bands" : "Price bands";
  return "Platform default";
}

export function AdminVenueSlotFee({ venue }: { venue: { id: string; name: string; slotFeeType?: unknown; slotFeePercent?: unknown; slotFeeFixed?: unknown; slotFeeBands?: unknown } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="h-auto px-2 py-1 text-xs underline-offset-2 hover:underline"
        onClick={() => setOpen(true)}
        data-testid={`button-slot-fee-${venue.id}`}
      >
        {venueSlotFeeSummary(venue)}
      </Button>
      {open && <VenueSlotFeeDialog venueId={venue.id} venueName={venue.name} onClose={() => setOpen(false)} />}
    </>
  );
}

function VenueSlotFeeDialog({ venueId, venueName, onClose }: { venueId: string; venueName: string; onClose: () => void }) {
  const { toast } = useToast();
  const cache = useQueryClient();
  const { data, isLoading, isError } = useQuery<VenueFeeResponse>({ queryKey: ["/api/admin/venues", venueId, "slot-fee"] });
  const [type, setType] = useState<SlotFeeType | "default">("default");
  const [percent, setPercent] = useState("20");
  const [fixed, setFixed] = useState("4");
  const [rows, setRows] = useState<BandRow[]>(rowsFromBands(DEFAULT_SLOT_FEE_SETTINGS.bands));
  const [error, setError] = useState("");

  useEffect(() => {
    if (!data) return;
    setType(data.own.type ?? "default");
    setPercent(String(data.own.percent ?? data.platform.percent));
    setFixed(String(data.own.fixed ?? data.platform.fixed));
    setRows(rowsFromBands(data.own.bands ?? data.platform.bands));
  }, [data]);

  const platform = data?.platform ?? DEFAULT_SLOT_FEE_SETTINGS;
  const problem = type === "default" ? null : formProblem(type, percent, fixed, rows);
  const settings: SlotFeeSettings | null = type === "default"
    ? platform
    : problem
      ? null
      : { type, percent: Number(percent), fixed: Number(fixed), bands: bandsFromRows(rows), unit: platform.unit };

  const save = useMutation({
    mutationFn: async () => {
      if (problem) throw new Error(problem);
      const body = type === "default" ? { type: null } : feeBody(type, percent, fixed, rows);
      const response = await apiRequest("PUT", `/api/admin/venues/${venueId}/slot-fee`, body);
      return response.json();
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["/api/admin/venues"] });
      toast({ title: "Venue fee saved", description: `${venueName}: new slot bookings use it. Existing bookings keep their fee.` });
      onClose();
    },
    onError: (failure: Error) => setError(readableError(failure)),
  });

  const options: Array<{ value: SlotFeeType | "default"; label: string }> = [
    { value: "default", label: "Platform default" },
    { value: "percent", label: "Percentage" },
    { value: "fixed", label: `Fixed per ${unitWord(platform.unit)}` },
    { value: "bands", label: "Price bands" },
  ];

  return (
    <Dialog open onOpenChange={(value) => { if (!value && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg" data-testid="dialog-venue-slot-fee">
        <DialogHeader>
          <DialogTitle>Great's fee on slots</DialogTitle>
          <DialogDescription>{venueName}</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : isError ? (
          <p className="text-sm text-red-700">Could not load this venue's fee. Close and try again.</p>
        ) : (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); setError(""); save.mutate(); }}>
            <p className="text-sm text-muted-foreground">
              Comes out of the great price; the participant pays nothing on top. Only new bookings use a change.
            </p>
            <TypeChoice idPrefix="venue-slot-fee" value={type} onChange={setType} options={options} />
            {type === "default" && (
              <p className="text-sm text-muted-foreground" data-testid="venue-slot-fee-default">
                The platform default applies: {platform.type === "percent"
                  ? `${platform.percent}% of the great price`
                  : platform.type === "fixed"
                    ? `${euro(platform.fixed)} per ${unitWord(platform.unit)}`
                    : `price bands per ${unitWord(platform.unit)}`}. Change it under Payments.
              </p>
            )}
            {type === "percent" && (
              <div className="flex items-center gap-2 text-sm">
                <Label htmlFor="venue-slot-fee-percent">Percentage of the great price</Label>
                <Input id="venue-slot-fee-percent" className="h-8 w-24" type="number" min="0" max="100" step="0.01"
                  value={percent} onChange={(event) => setPercent(event.target.value)} data-testid="venue-slot-fee-percent" />
                <span>%</span>
              </div>
            )}
            {type === "fixed" && (
              <div className="flex items-center gap-2 text-sm">
                <Label htmlFor="venue-slot-fee-fixed">Amount per {unitWord(platform.unit)}</Label>
                <span>€</span>
                <Input id="venue-slot-fee-fixed" className="h-8 w-24" type="number" min="0" step="0.01"
                  value={fixed} onChange={(event) => setFixed(event.target.value)} data-testid="venue-slot-fee-fixed" />
              </div>
            )}
            {type === "bands" && (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">By the price per person, per {unitWord(platform.unit)}.</p>
                <BandsEditor idPrefix="venue-slot-fee" rows={rows} onChange={setRows} />
              </div>
            )}
            <p className="rounded-md border border-indigo-200 bg-indigo-50 p-2 text-sm text-indigo-950" data-testid="venue-slot-fee-example">
              {exampleLine(settings)}
            </p>
            {(problem || error) && <p role="alert" className="text-sm text-red-700">{error || problem}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={save.isPending || !!problem} data-testid="button-save-venue-slot-fee">
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
