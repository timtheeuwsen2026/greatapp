import { ShieldAlert } from "lucide-react";
import { slotPayBlockedLine, slotPolicyAcceptLabel } from "@shared/slotRefundPolicy";

/**
 * GET /api/slot-checkout/:experienceId. For any event that is not a venue
 * slot time it is { isSlot: false } and the checkout shows nothing new.
 */
export type SlotCheckoutTermsData =
  | { isSlot: false }
  | {
      isSlot: true;
      slotId: string;
      title: string;
      venueName: string | null;
      day: string;
      startTime: string;
      endTime: string;
      when: string;
      startsAt: string | null;
      currency: string;
      pricingMode: "fixed" | "pwyw";
      price: number;
      walkInPrice: number | null;
      refundPolicy: "non_refundable" | "flexible";
      refundHours: number | null;
      refundUntil: string | null;
      policyText: string;
      houseRules: string | null;
      dateCancelled: boolean;
    };

export type SlotTerms = Extract<SlotCheckoutTermsData, { isSlot: true }>;

export function isSlotTerms(data: SlotCheckoutTermsData | null | undefined): data is SlotTerms {
  return !!data && (data as any).isSlot === true;
}

function money(amount: number, currency: string): string {
  const code = (currency || "EUR").toUpperCase();
  return code === "EUR" ? `€${amount.toFixed(2)}` : `${code} ${amount.toFixed(2)}`;
}

/**
 * The venue slot block of the checkout (Tim, 122.4 and 122.5): the great
 * price with the walk-in price crossed out, the refund policy in plain words,
 * the house rules, and the box the participant ticks before they can pay.
 */
export function SlotCheckoutTerms({
  terms,
  accepted,
  onAcceptedChange,
  disabled,
}: {
  terms: SlotTerms;
  accepted: boolean;
  onAcceptedChange: (accepted: boolean) => void;
  disabled?: boolean;
}) {
  if (terms.dateCancelled) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert" data-testid="slot-checkout-date-cancelled">
        The venue cancelled this date, so it can&apos;t be booked. Pick another date.
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 text-sm" data-testid="slot-checkout-terms">
      <div>
        <p className="font-semibold text-gray-900">{terms.title}</p>
        <p className="text-gray-600">
          {terms.when}
          {terms.venueName ? ` · ${terms.venueName}` : ""}
        </p>
      </div>

      {terms.pricingMode === "fixed" && terms.price > 0 && (
        <p className="flex items-baseline gap-2" data-testid="slot-checkout-price">
          <span className="text-lg font-bold text-gray-900">{money(terms.price, terms.currency)}</span>
          {terms.walkInPrice != null && (
            <span className="text-gray-500 line-through" data-testid="slot-checkout-walk-in">
              {money(terms.walkInPrice, terms.currency)}
            </span>
          )}
          <span className="text-xs text-gray-500">per person</span>
        </p>
      )}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Refund policy</p>
        <p className="mt-0.5 text-gray-800" data-testid="slot-checkout-policy">{terms.policyText}</p>
      </div>

      {terms.houseRules && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">House rules</p>
          <p className="mt-0.5 whitespace-pre-line text-gray-800" data-testid="slot-checkout-house-rules">{terms.houseRules}</p>
        </div>
      )}

      <label
        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${accepted ? "border-primary bg-primary/5" : "border-amber-300 bg-amber-50"}`}
        data-testid="slot-checkout-accept-label"
      >
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 shrink-0 accent-[#4326E6]"
          checked={accepted}
          disabled={disabled}
          onChange={(event) => onAcceptedChange(event.target.checked)}
          data-testid="slot-checkout-accept"
        />
        <span className="font-medium text-gray-900">{slotPolicyAcceptLabel(!!terms.houseRules)}</span>
      </label>
    </div>
  );
}

/** Where the payment form goes until the box is ticked. */
export function SlotPayLocked({ loading, houseRules = false }: { loading?: boolean; houseRules?: boolean }) {
  return (
    <div className="space-y-4" data-testid="slot-pay-locked">
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      ) : (
        <p className="flex items-start gap-2 rounded-md bg-gray-50 p-3 text-sm text-gray-600">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          {slotPayBlockedLine(houseRules)}
        </p>
      )}
      <button
        type="button"
        disabled
        className="h-11 w-full rounded-md bg-gray-300 text-sm font-semibold text-gray-500"
        data-testid="button-complete-booking"
      >
        Pay
      </button>
    </div>
  );
}
