import type { SlotPriceView } from "@shared/slotCards";

/**
 * A slot's price as cards, rows and the detail show it (Tim, 122.1): the great
 * price, the walk-in price crossed out next to it and the discount, when the
 * venue filled in both. Pay what you want and free say so.
 */
export function SlotPrice({
  price,
  className = "",
  walkInClassName = "text-gray-500",
  discountClassName = "text-emerald-700 dark:text-emerald-400",
  testId = "slot-price",
  stacked = false,
}: {
  price: SlotPriceView;
  /** The walk-in price under the great price, right-aligned (a narrow row). */
  stacked?: boolean;
  className?: string;
  walkInClassName?: string;
  discountClassName?: string;
  testId?: string;
}) {
  return (
    <span
      className={`inline-flex ${stacked ? "flex-col items-end" : "flex-wrap items-baseline gap-x-1.5"} ${className}`}
      data-testid={testId}
    >
      <span data-testid={`${testId}-amount`}>{price.label}</span>
      {price.walkIn && (
        // Together, so a narrow row wraps them as one: "€25 −20%".
        <span className="inline-flex items-baseline gap-x-1.5">
          <span className="sr-only">instead of the walk-in price</span>
          <s className={`font-semibold ${walkInClassName}`} data-testid={`${testId}-walk-in`}>{price.walkIn}</s>
          {price.discountPct && (
            <span className={`font-bold ${discountClassName}`} data-testid={`${testId}-discount`}>−{price.discountPct}%</span>
          )}
        </span>
      )}
    </span>
  );
}
