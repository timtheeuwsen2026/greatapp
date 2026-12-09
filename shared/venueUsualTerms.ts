import { z } from "zod";

/**
 * A venue's usual terms (Tim, point 78; board Slot 6, "How do you like to
 * work together"). Every collab starts from these and the venue can change
 * them per collab in the deal room. Match cards show them with amounts
 * (point 79a(1)); a match puts them in the chat as the first deal card.
 *
 * The ids follow the one deal list (shared/eventPartners) where a term is the
 * same deal: milestone_barter, commission_per_ticket, member_discount,
 * brand_barter, content_license.
 */
export const USUAL_TERM_TYPES = [
  { id: "free_to_use", label: "Free to use", hint: "No fee for the space, you agree what you get in return" },
  { id: "space_fee", label: "Fee for the space", hint: "What you ask for the space" },
  { id: "milestone_barter", label: "Bring people, get a reward", hint: "A group brings people and gets something back" },
  { id: "commission_per_ticket", label: "Commission per ticket", hint: "A share of ticket and add-on sales" },
  { id: "member_discount", label: "Discount for the group's members", hint: "People from the group you work with get a discount at your space" },
  { id: "brand_barter", label: "Goods for exposure", hint: "Goods or exposure instead of money" },
  { id: "content_license", label: "Content license", hint: "Photo or video of your space" },
  { id: "custom", label: "Custom deal", hint: "Anything else, in words" },
] as const;

export type UsualTermType = (typeof USUAL_TERM_TYPES)[number]["id"];

export const SPACE_FEE_UNITS = [
  { id: "hour", label: "per hour" },
  { id: "person", label: "per person" },
] as const;

export type UsualTerm = {
  type: UsualTermType;
  /** space_fee: the price. */
  amount?: number | null;
  /** space_fee: hour | person. */
  unit?: "hour" | "person" | null;
  currency?: string | null;
  /** milestone_barter: the reward comes after this many people. */
  target?: number | null;
  /** milestone_barter: the reward, in words ("Free spot"). */
  reward?: string | null;
  /** commission_per_ticket, member_discount: a percentage. */
  percentage?: number | null;
  /** custom, brand_barter, content_license: in words. */
  note?: string | null;
};

export type VenueUsualTerms = { terms: UsualTerm[] };

const TYPE_IDS = USUAL_TERM_TYPES.map((entry) => entry.id) as [UsualTermType, ...UsualTermType[]];

const money = z.union([z.coerce.number().min(0).max(100000), z.null()]).optional()
  .transform((value) => (value == null ? null : Math.round(value * 100) / 100));
const percent = z.union([z.coerce.number().min(0).max(100), z.null()]).optional()
  .transform((value) => (value == null ? null : Math.round(value * 10) / 10));
const words = z.string().trim().max(300).optional().nullable().transform((value) => (value ? value : null));

export const usualTermSchema = z.object({
  type: z.enum(TYPE_IDS),
  amount: money,
  unit: z.enum(["hour", "person"]).optional().nullable(),
  currency: z.string().trim().length(3).optional().nullable().transform((value) => (value ? value.toUpperCase() : "EUR")),
  target: z.union([z.coerce.number().int().min(1).max(10000), z.null()]).optional(),
  reward: words,
  percentage: percent,
  note: words,
});

export const usualTermsInputSchema = z.object({
  terms: z.array(usualTermSchema).max(USUAL_TERM_TYPES.length)
    // One line per type, in the list's order.
    .transform((terms) => TYPE_IDS
      .map((id) => terms.find((term) => term.type === id))
      .filter((term): term is z.infer<typeof usualTermSchema> => !!term)),
  askMeFirst: z.boolean().optional().default(false),
});

export type UsualTermsInput = z.infer<typeof usualTermsInputSchema>;

/** The starting values a term gets when the venue ticks it, as on Slot 6. */
export function defaultUsualTerm(type: UsualTermType): UsualTerm {
  switch (type) {
    case "space_fee":
      return { type, amount: 25, unit: "hour", currency: "EUR" };
    case "milestone_barter":
      return { type, target: 7, reward: "Free spot" };
    case "commission_per_ticket":
      return { type, percentage: 10 };
    case "member_discount":
      return { type, percentage: 10 };
    default:
      return { type };
  }
}

function euro(amount: number | null | undefined, currency?: string | null): string {
  const value = Number(amount ?? 0);
  const code = String(currency || "EUR").toUpperCase();
  const symbol = code === "EUR" ? "€" : code === "GBP" ? "£" : code === "USD" ? "$" : `${code} `;
  return `${symbol}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

/**
 * One line per term, with the amounts, for a Match card or the first deal
 * card in the chat: "€25 per hour for the space", "Free spot after 7 people".
 */
export function usualTermLine(term: UsualTerm): string {
  switch (term.type) {
    case "free_to_use":
      return "Free to use the space";
    case "space_fee":
      return term.amount
        ? `${euro(term.amount, term.currency)} ${term.unit === "person" ? "per person" : "per hour"} for the space`
        : "Fee for the space";
    case "milestone_barter":
      return term.target
        ? `${term.reward || "A reward"} after ${term.target} people`
        : "Bring people, get a reward";
    case "commission_per_ticket":
      return term.percentage != null ? `${term.percentage}% of ticket and add-on sales` : "Commission per ticket";
    case "member_discount":
      return term.percentage != null ? `${term.percentage}% off for the group's members` : "Discount for the group's members";
    case "brand_barter":
      return term.note ? `Goods for exposure: ${term.note}` : "Goods for exposure";
    case "content_license":
      return term.note ? `Content license: ${term.note}` : "Photo or video of the space";
    case "custom":
      return term.note || "Custom deal";
    default:
      return "";
  }
}

export function usualTermLines(value: VenueUsualTerms | null | undefined): string[] {
  return (value?.terms ?? []).map(usualTermLine).filter(Boolean);
}
