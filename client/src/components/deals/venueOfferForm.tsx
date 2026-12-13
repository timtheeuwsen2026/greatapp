import { useEffect } from "react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  getVenueDealOptions,
  getVenueDealSelectionError,
  getVenueDealTermsKey,
} from "@shared/venueDealModels";

/**
 * The venue's offer form: the deal fields of "Offer to Host" and of a counter
 * offer. Moved out of the venue dashboard (point 91) so the counter offer in a
 * deal room is the same form the dashboard always had.
 */

export type VenueOfferForm = {
  venueId: string;
  model: string;
  fixedFee: string;
  perHeadAmount: string;
  perRoomPerNight: string;
  minimumSpend: string;
  revenueSharePct: string;
  accessFee: string;
  /** Barter Deal: what each side supplies, in words (point 57). */
  barterTerms: string;
  message: string;
};

// The model is left blank on purpose. Defaulting it to access_only pinned a
// deal that a multi-day event never offers, which pushed a fifth, invalid
// option into the dropdown; VenueDealFields picks the first valid one instead.
export const emptyVenueOfferForm = (): VenueOfferForm => ({
  venueId: "",
  model: "",
  fixedFee: "",
  perHeadAmount: "",
  perRoomPerNight: "",
  minimumSpend: "",
  revenueSharePct: "",
  accessFee: "",
  barterTerms: "",
  message: "",
});

export function venueOfferFormFromContract(contract: any, venueId: string): VenueOfferForm {
  const terms = contract?.terms || {};
  return {
    ...emptyVenueOfferForm(),
    venueId,
    model: contract?.model || "",
    fixedFee: terms.fixedFee != null ? String(terms.fixedFee) : "",
    perHeadAmount: terms.perHeadAmount != null ? String(terms.perHeadAmount) : "",
    perRoomPerNight: terms.perRoomPerNight != null ? String(terms.perRoomPerNight) : "",
    minimumSpend: terms.minimumSpend != null ? String(terms.minimumSpend) : "",
    revenueSharePct: terms.revenueSharePct != null ? String(terms.revenueSharePct) : "",
    accessFee: terms.accessFee != null ? String(terms.accessFee) : "",
    barterTerms: typeof terms.barterTerms === "string" && terms.barterTerms !== "0" ? terms.barterTerms : "",
  };
}

export function formatEventDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

// Nights the space is held. Turns the creator's per-night rate into a real figure.
export function nightsBetween(start: string | Date | null | undefined, end: string | Date | null | undefined): number {
  if (!start) return 0;
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : startDate;
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return 0;
  return Math.max(0, Math.round((endDate.getTime() - startDate.getTime()) / 86400000));
}

// How long the space is committed for — the thing a venue is really agreeing to.
export function describeEventDuration(start: string | Date | null | undefined, end: string | Date | null | undefined): string {
  if (!start) return "—";
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : startDate;
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return "—";

  const days = Math.round((endDate.getTime() - startDate.getTime()) / 86400000);
  if (days <= 0) return "Single day";
  return `${days} night${days === 1 ? "" : "s"} (${days + 1} days)`;
}

// Each model keeps its number under its own terms key; the vocabulary owns
// that mapping so the venue's counter-offer stores what the creator's builder
// and the payout engine expect to read.
const OFFER_FIELD_BY_TERMS_KEY: Record<string, keyof VenueOfferForm> = {
  revenueSharePct: "revenueSharePct",
  perHeadAmount: "perHeadAmount",
  perRoomPerNight: "perRoomPerNight",
  minimumSpend: "minimumSpend",
  accessFee: "accessFee",
  fixedFee: "fixedFee",
};

export function venueOfferTerms(form: VenueOfferForm): Record<string, number | string> {
  const termsKey = getVenueDealTermsKey(form.model);
  if (!termsKey) return {};
  // Barter has words, not an amount. This used to send the number 0, which
  // the organiser then read as the venue's terms.
  if (termsKey === "barterTerms") return { barterTerms: form.barterTerms.trim() };
  const field = OFFER_FIELD_BY_TERMS_KEY[termsKey];
  return { [termsKey]: Number(form[field] || 0) };
}

export function isVenueOfferFormValid(form: VenueOfferForm, allowUntracked = false): boolean {
  const termsKey = getVenueDealTermsKey(form.model);
  if (!termsKey) return false;
  if (termsKey === "barterTerms") return true;
  const value = Number(form[OFFER_FIELD_BY_TERMS_KEY[termsKey]] || 0);
  return getVenueDealSelectionError(form.model, value, allowUntracked) === null;
}

/**
 * Money in the currency it was actually taken in.
 *
 * The ledger cards printed a literal "$" in front of every figure, so a venue
 * on a EUR event read "8 dollars" for what was 8 euros.
 */
export function formatVenueMoney(amount: number | null | undefined, currency?: string | null): string {
  const value = Number(amount);
  const safe = Number.isFinite(value) ? value : 0;
  const code = String(currency || "EUR").toUpperCase();
  const symbol = ({ USD: "$", EUR: "€", GBP: "£" } as Record<string, string>)[code] || `${code} `;
  return `${symbol}${safe.toFixed(2)}`;
}

export function VenueDealFields({ form, setForm, currency, isDaytime, allowUntracked = false }: {
  form: VenueOfferForm;
  setForm: any;
  currency?: string;
  isDaytime: boolean;
  /** The event's admin unlock for the untracked manual agreement. */
  allowUntracked?: boolean;
}) {
  const currencyCode = String(currency || "EUR").toUpperCase();
  const symbol = ({ USD: "$", EUR: "€", GBP: "£" } as Record<string, string>)[currencyCode] || currencyCode;
  // The same list the creator saw for this event length — a counter-offer can
  // only ever be made in the vocabulary the deal was proposed in.
  const options = getVenueDealOptions({
    isDaytime,
    surface: "venue",
    currencySymbol: symbol,
    currentValue: form.model,
    allowUntracked,
  });
  const selected = options.find((option) => option.value === form.model);
  const field = selected?.termsKey ? OFFER_FIELD_BY_TERMS_KEY[selected.termsKey] : null;

  // Opening the modal with nothing chosen — or with a deal that does not apply
  // to this event's length — lands on the first deal the creator could have
  // proposed, rather than showing an empty trigger.
  const firstOption = options[0]?.value;
  useEffect(() => {
    if (!selected && firstOption) {
      setForm((current: VenueOfferForm) => ({ ...current, model: firstOption }));
    }
  }, [selected, firstOption, setForm]);

  return (
    <>
      <div>
        <Label>Commercial Model</Label>
        <Select value={form.model} onValueChange={(model) => setForm((current: VenueOfferForm) => ({ ...current, model }))}>
          <SelectTrigger data-testid="select-venue-offer-model"><SelectValue /></SelectTrigger>
          <SelectContent>
            {options.filter((option) => !option.untracked).map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
            {options.some((option) => option.untracked) && (
              <SelectGroup>
                <SelectSeparator />
                <SelectLabel className="text-[11px] font-medium uppercase tracking-wide text-amber-700">
                  Exception — the app cannot track this
                </SelectLabel>
                {options.filter((option) => option.untracked).map((option) => (
                  <SelectItem key={option.value} value={option.value} className="text-amber-800">
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        {selected?.untracked ? (
          <p className="mt-1 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
            {selected.description} Use this only when there is no way to take the
            money through the app.
          </p>
        ) : (
          selected && <p className="mt-1 text-xs text-gray-500">{selected.description}</p>
        )}
      </div>

      {selected?.termsKey === "barterTerms" && (
        <div>
          <Label>What each side supplies and gets</Label>
          <Textarea
            rows={4}
            maxLength={2000}
            placeholder="For example: we give 50 runners a free coffee after the run, you mention us in two stories."
            value={form.barterTerms}
            onChange={(event) => setForm((current: VenueOfferForm) => ({ ...current, barterTerms: event.target.value }))}
            data-testid="input-venue-offer-barter"
          />
          <p className="mt-1 text-xs text-gray-500">Add-ons are always paid to you at your own price, also on a barter deal.</p>
        </div>
      )}

      {selected && field && (
        <div>
          <Label>{selected.valueKind === "none" ? `${selected.valueLabel} (optional)` : selected.valueLabel}</Label>
          <Input
            type="number"
            min={selected.valueKind === "none" ? "0" : "0.01"}
            max={selected.valueKind === "percent" ? "100" : undefined}
            step={selected.valueKind === "percent" ? "1" : "0.01"}
            value={form[field] as string}
            onChange={(event) => setForm((current: VenueOfferForm) => ({ ...current, [field]: event.target.value }))}
            data-testid="input-venue-offer-value"
          />
        </div>
      )}
    </>
  );
}

