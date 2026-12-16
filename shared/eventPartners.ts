/**
 * One event, several two-party partner deals. Partner type describes who they
 * are; the deal controls what they earn. Community, Affiliate, Sponsor and
 * Service Provider all use the same commission tracking and payout records.
 * Commission belongs only to sales attributed to that partner's accepted link.
 * Member Discount uses the existing discount-link checkout instead of a payout.
 * Venue proposals have their own operational fields and contract table.
 */

export type PartnerTypeId =
  | "community"
  | "sponsor_brand"
  | "service_provider"
  | "affiliate";

export type PartnerDealTypeId =
  | "commission_per_ticket"
  | "member_discount"
  | "milestone_barter"
  | "brand_barter"
  | "financial_sponsorship"
  | "content_license";

/** Where a partner entry has got to. Mirrors the venue invite's vocabulary. */
export type PartnerStatus = "draft" | "invited" | "confirmed" | "declined";

export type PartnerTypeOption = {
  id: PartnerTypeId;
  label: string;
  /** One line, shown under the chip in the Add Partner modal. */
  hint: string;
  /** Emoji used on the compact list row, where an icon component is overkill. */
  glyph: string;
  /** Which deals make sense for this type. Others stay selectable but unranked. */
  suggestedDeals: PartnerDealTypeId[];
};

export const PARTNER_TYPES: PartnerTypeOption[] = [
  {
    id: "community",
    label: "Community",
    hint: "A group that brings its own members",
    glyph: "👥",
    suggestedDeals: ["milestone_barter", "commission_per_ticket"],
  },
  {
    id: "sponsor_brand",
    label: "Sponsor / Brand",
    hint: "Supplies product, budget or kit for exposure",
    glyph: "⚡",
    suggestedDeals: ["brand_barter", "financial_sponsorship"],
  },
  {
    id: "service_provider",
    label: "Service Provider",
    hint: "A photographer, teacher, caterer or similar",
    glyph: "🛠️",
    suggestedDeals: ["content_license", "brand_barter", "financial_sponsorship"],
  },
  {
    id: "affiliate",
    label: "Affiliate",
    hint: "Drives ticket sales through their own reach, paid on commission",
    glyph: "📣",
    suggestedDeals: ["commission_per_ticket"],
  },
];

export type PartnerDealOption = {
  id: PartnerDealTypeId;
  label: string;
  description: string;
  /**
   * True when the deal is paid out of ticket revenue, and therefore appears in
   * the Commercial Model's percentage list and the Grand Total waterfall.
   */
  revenueShareEligible: boolean;
  /** Which extra field this deal needs before it can be saved. */
  requires: "percentage" | "attendee_target" | "product" | "amount" | "content_terms";
  /** One example under the explanatory line (Tim, 66.36d). */
  example?: string;
};

// Names and texts decided by Tim on 14 Nov (66.33, 66.36): one explanatory
// line and one example under each option.
export const PARTNER_DEAL_TYPES: PartnerDealOption[] = [
  {
    id: "member_discount",
    label: "Discount for their members",
    description: "Their members get a discount on the ticket.",
    example: "Good Soles members get 10% off with the code GOODSOLES",
    revenueShareEligible: false,
    requires: "percentage",
  },
  {
    id: "commission_per_ticket",
    label: "Commission per Ticket",
    description: "They earn a percentage of every ticket they sell through their link.",
    example: "10% per ticket: on a €10.00 ticket they earn €1.00",
    revenueShareEligible: true,
    requires: "percentage",
  },
  {
    id: "milestone_barter",
    label: "Bring people, get a reward",
    description: "They bring a number of people and get a reward from you: a free ticket, or anything you write in.",
    example: "bring 7, go free · bring 3, get a T-shirt from Strong X",
    revenueShareEligible: false,
    requires: "attendee_target",
  },
  {
    id: "brand_barter",
    label: "Goods for exposure",
    description: "They supply goods or kit and you give exposure in return.",
    example: "50 cans of cold brew for the bar named on the poster and two stories",
    revenueShareEligible: false,
    requires: "product",
  },
  {
    id: "financial_sponsorship",
    label: "Financial Sponsorship",
    description: "They pay money towards the event and get visibility.",
    example: "€500 towards the event, their logo on the poster and a mention at the start",
    revenueShareEligible: false,
    requires: "amount",
  },
  {
    id: "content_license",
    label: "Content License",
    description: "Photo or video, licensed on agreed terms rather than bought outright.",
    revenueShareEligible: false,
    requires: "content_terms",
  },
];

/** Content License splits three ways once chosen — how the creator is paid. */
export const CONTENT_LICENSE_SUBTYPES = [
  { id: "barter", label: "Barter", hint: "Product or access in exchange for usage rights" },
  { id: "flat_fee", label: "Flat fee", hint: "A fixed payment for usage rights" },
  { id: "free_attribution", label: "Free with attribution", hint: "Credit only, no payment" },
] as const;

export type ContentLicenseSubtype = (typeof CONTENT_LICENSE_SUBTYPES)[number]["id"];

/**
 * Which deals a given partner type may actually be offered.
 *
 * Financial Sponsorship was selectable on every type, including Community —
 * so a run club bringing thirty runners was offered a deal that reads as the
 * run club paying to attend. Nobody would pick it deliberately, but it sat
 * there in the list implying it was a normal thing to ask of a community.
 * Money paid *to* the organiser is a brand's move, so it is a brand's option.
 *
 * Everything not named here stays available to everyone: the point is to
 * remove one nonsensical combination, not to prescribe what a partner may
 * agree to.
 */
const DEAL_TYPE_RESTRICTIONS: Partial<Record<PartnerDealTypeId, PartnerTypeId[]>> = {
  financial_sponsorship: ["sponsor_brand"],
};

export function dealAvailableForPartnerType(
  dealType: unknown,
  partnerType: unknown,
): boolean {
  const allowed = DEAL_TYPE_RESTRICTIONS[dealType as PartnerDealTypeId];
  if (!allowed) return true;
  return allowed.includes(partnerType as PartnerTypeId);
}

/** The deals this partner type can be offered, in list order. */
export function dealTypesForPartnerType(partnerType: unknown): PartnerDealOption[] {
  return PARTNER_DEAL_TYPES.filter((deal) =>
    dealAvailableForPartnerType(deal.id, partnerType));
}

/** Why a deal is not offered, for the one case where it is worth saying. */
export function dealRestrictionReason(dealType: unknown): string | null {
  if (dealType === "financial_sponsorship") {
    return "Financial Sponsorship is a Sponsor / Brand deal — money paid towards the event, not something to ask of a community or a service provider.";
  }
  return null;
}

/**
 * How a deal settles, which is the only grouping that makes the Commercial
 * Model readable.
 *
 *  - `per_unit` — scales with what the event sells. A percentage or a per-head
 *    amount: nobody knows the figure until the tickets are sold.
 *  - `flat` — one number, agreed now, whichever way it travels.
 *  - `barter` — no money moves at all.
 *
 * Mixing the three in one list is what made the summary unreadable: a "15%"
 * and a "€100" and a "product for exposure" sitting side by side look like
 * three numbers of the same kind, and they are not comparable at all.
 */
export type DealTier = "per_unit" | "flat" | "barter";

/**
 * Who a barter partner's committed supply is for.
 *
 *  - `host` — the recruiting host's Milestone Barter reward. The default,
 *    because it is what every barter deal written before this choice existed
 *    already meant.
 *  - `participants` — the event's Participant Referral Perk, so individual
 *    guests who bring friends draw on it instead.
 */
export type BarterAllocation = "host" | "participants";

export const BARTER_ALLOCATIONS: Array<{
  id: BarterAllocation;
  label: string;
  hint: string;
}> = [
  {
    id: "host",
    label: "The host who brings the people",
    hint: "One account earns it for recruiting — their reward for bringing people.",
  },
  {
    id: "participants",
    label: "Individual participants who refer friends",
    hint: "Funds the Participant Referral Perk on the Pricing step instead.",
  },
];

export const DEAL_TIERS: Array<{ id: DealTier; label: string; glyph: string }> = [
  { id: "per_unit", label: "Per-unit", glyph: "↕" },
  { id: "flat", label: "Flat", glyph: "€" },
  { id: "barter", label: "Barter", glyph: "◇" },
];

export function dealTierLabel(tier: DealTier): string {
  return DEAL_TIERS.find((entry) => entry.id === tier)?.label || "";
}

export function dealTierGlyph(tier: DealTier): string {
  return DEAL_TIERS.find((entry) => entry.id === tier)?.glyph || "";
}

/** Which tier a partner's deal settles in. */
export function partnerDealTier(
  partner: { dealType?: unknown; terms?: PartnerTerms | null },
): DealTier {
  switch (partner?.dealType) {
    case "commission_per_ticket":
    case "member_discount":
      return "per_unit";
    case "financial_sponsorship":
      return "flat";
    case "content_license":
      return partner?.terms?.licenseSubtype === "flat_fee" ? "flat" : "barter";
    case "milestone_barter":
    case "brand_barter":
    default:
      return "barter";
  }
}

/**
 * What this partner actually brings to the event, in three or four words.
 *
 * The deal terms say what they are paid; this says what they are paid *for*,
 * and without it a list of percentages beside a list of names does not tell an
 * organiser why any of them are on the event. Where the organiser has already
 * described it — a brand barter's product line — that is used verbatim rather
 * than replaced with a generic phrase.
 */
export function partnerBringsLine(
  partner: { partnerType?: unknown; dealType?: unknown; terms?: PartnerTerms | null },
): string {
  const described = String(partner?.terms?.productDescription || "").trim();
  if (partner?.dealType === "brand_barter" && described) {
    return described.length > 80 ? `${described.slice(0, 77)}…` : described;
  }

  switch (partner?.partnerType) {
    case "community":
      return "its members";
    case "sponsor_brand":
      return partner?.dealType === "financial_sponsorship"
        ? "budget for the event"
        : partner?.dealType === "content_license"
          ? "content, for exposure"
          : "products, for exposure";
    case "service_provider":
      return partner?.dealType === "content_license"
        ? "content, licensed to you"
        : "a service for the event";
    case "affiliate":
      return "ticket sales";
    default:
      return "";
  }
}

/**
 * The partner card's second line: what they bring and what they get. A goods
 * deal is described once, in the partner's own words, because that sentence is
 * both what they bring and what the deal says. Every other deal is the two
 * parts joined, so "Brings: its members · 10% off tickets through their member
 * link".
 */
export function partnerCardSummary(
  partner: { partnerType?: unknown; dealType?: unknown; terms?: PartnerTerms | null },
  currencySymbol = "€",
): string {
  const terms = partnerTermSummary(partner, currencySymbol);
  const brings = partnerBringsLine(partner);
  if (partner?.dealType === "brand_barter" && String(partner?.terms?.productDescription || "").trim()) {
    return `Brings: ${terms}`;
  }
  return [brings && `Brings: ${brings}`, terms].filter(Boolean).join(" · ");
}

/** How a partner was found. Drives whether an invite email or a link is sent. */
export type PartnerSourceId = "platform" | "invite_link";

/**
 * The terms a partner entry carries. Only the fields its deal type needs are
 * ever populated — the same shape `promotion_deals.terms` already uses, plus
 * the two fields the content licence and the affiliate pool need.
 */
export type PartnerTerms = {
  discountPct?: number;
  /** commission_per_ticket — percentage of ticket revenue. */
  commissionPct?: number;
  /**
   * milestone_barter — a *ratio*, not a threshold.
   *
   * `milestoneRewardTickets` is the reward quantity and
   * `milestoneAttendeeTarget` the number of people it takes to earn it, so the
   * pair reads "1 per 1" or "2 per 10". The old fixed-threshold reading is the
   * first rung of the same ratio, which is why the two column names are kept:
   * the fulfilment engine and `promotion_deals` both already store them, and
   * renaming would have meant a migration for no change in meaning.
   */
  milestoneAttendeeTarget?: number;
  milestoneRewardTickets?: number;
  /**
   * What they actually earn. Free text because the reward is very often not a
   * ticket — "20 T-shirts from Strong X for 20 people" is a real deal that a
   * ticket-only reward could not express at all.
   */
  milestoneRewardDescription?: string;
  /** brand_barter — what the brand supplies and what they get back. */
  productDescription?: string;
  /**
   * Where this partner's barter supply is pointed — and it is one or the
   * other, never both.
   *
   * A barter partner commits a finite quantity of something: twenty T-shirts,
   * five 1-on-1 sessions. Two separate mechanisms can spend it — the recruiting
   * host's Milestone Barter reward, and the Participant Referral Perk that
   * rewards individual guests for bringing friends. Nothing on the platform
   * tracks the remaining stock, so letting both draw on one supply at once
   * would let an organiser promise more sessions than Chris ever agreed to,
   * and the first anyone would hear of it is a participant turning up to claim
   * the sixth of five.
   *
   * So the organiser points the supply once, when the proposal goes out. Until
   * real inventory tracking exists this stays a single either/or choice rather
   * than a split — see `docs/PARTNER_MODEL_OPEN_QUESTIONS.md`.
   *
   * Only a barter-tier deal carries this; there is no supply to point on a
   * commission or a cash sponsorship.
   */
  barterAllocation?: BarterAllocation;
  /** financial_sponsorship / content_license flat fee. */
  amount?: number;
  currency?: string;
  /** content_license only. */
  licenseSubtype?: ContentLicenseSubtype;
  licenseScope?: string;
  licenseExpiresDays?: number | null;
  /** affiliate only — surfaced on the Collab board for any qualifying affiliate. */
  showInExperiencePool?: boolean;
  /** affiliate only — the onboarded account this deal is assigned to. */
  assignedAffiliateId?: string | null;
  notes?: string;
};

/** One row in the Partners step. Stored as JSON on the draft, as a row once published. */
export type EventPartnerEntry = {
  id: string;
  partnerType: PartnerTypeId;
  /** Display name, whether or not the partner has an account here. */
  name: string;
  /** Set when the partner is an existing account. */
  partnerUserId?: string | null;
  /** Set when they were invited by email rather than picked from the platform. */
  email?: string | null;
  source: PartnerSourceId;
  dealType: PartnerDealTypeId;
  terms: PartnerTerms;
  status: PartnerStatus;
  /** The token behind great.app/invite/<token>, for a partner not yet on Great. */
  inviteToken?: string | null;
  /** The ?ref= code that attributes arrivals to this partner. */
  refCode?: string | null;
};

const PARTNER_TYPE_IDS = new Set<string>(PARTNER_TYPES.map((type) => type.id));
const PARTNER_DEAL_IDS = new Set<string>(PARTNER_DEAL_TYPES.map((deal) => deal.id));
const PARTNER_STATUSES = new Set<string>(["draft", "invited", "confirmed", "declined"]);

export function isPartnerType(value: unknown): value is PartnerTypeId {
  return PARTNER_TYPE_IDS.has(String(value ?? ""));
}

export function isPartnerDealType(value: unknown): value is PartnerDealTypeId {
  return PARTNER_DEAL_IDS.has(String(value ?? ""));
}

export function partnerTypeLabel(value: unknown): string {
  return PARTNER_TYPES.find((type) => type.id === value)?.label || "Partner";
}

export function partnerTypeGlyph(value: unknown): string {
  return PARTNER_TYPES.find((type) => type.id === value)?.glyph || "🤝";
}

export function partnerDealLabel(value: unknown): string {
  return PARTNER_DEAL_TYPES.find((deal) => deal.id === value)?.label || "Deal";
}

/**
 * Does this deal take its money out of ticket revenue?
 *
 * The single question the Pricing step asks of every partner. A `true` here is
 * what puts a partner in the Commercial Model's percentage list and a row in
 * the Grand Total waterfall; a `false` means they are settled outside tickets
 * entirely and must never reduce the ticket net.
 */
export function revenueShareEligible(dealType: unknown): boolean {
  return PARTNER_DEAL_TYPES.find((deal) => deal.id === dealType)?.revenueShareEligible === true;
}

/** Every partner whose deal pulls from tickets, in list order. */
export function revenueSharePartners<T extends { dealType?: unknown }>(partners: T[]): T[] {
  return (Array.isArray(partners) ? partners : []).filter((partner) =>
    revenueShareEligible(partner?.dealType));
}

/** The percentage a partner takes, or 0 for anyone settled outside tickets. */
export function partnerSharePct(partner: { dealType?: unknown; terms?: PartnerTerms | null }): number {
  if (!revenueShareEligible(partner?.dealType)) return 0;
  const pct = Number(partner?.terms?.commissionPct);
  return Number.isFinite(pct) && pct > 0 ? pct : 0;
}

/**
 * 66.33: the partners on Commission per Ticket, by name. The option is always
 * offered in the Partners step, because the ticket price is only set later, on
 * Pricing. So publishing checks that a ticket has a price once one of these is
 * on the event, and Pricing warns when the event is free.
 */
export function commissionPartnerNames(partners: Array<{ dealType?: unknown; status?: unknown; name?: unknown }>): string[] {
  return (Array.isArray(partners) ? partners : [])
    .filter((partner) => partner?.dealType === "commission_per_ticket" && partner?.status !== "declined")
    .map((partner) => String(partner?.name || "").trim() || "A partner");
}

/**
 * The name of the commission line on Pricing (Tim, 64.7 and 64.8). The line
 * takes the highest rate on every ticket, because a booking pays one partner
 * only. It was always called "Participant Cashback", also when the rate was a
 * partner's. Undefined when the participant cashback is the higher rate.
 */
export function partnerCommissionLineLabel(
  partners: Array<{ dealType?: unknown; status?: unknown; name?: unknown; terms?: PartnerTerms | null }>,
  cashbackPct = 0,
): string | undefined {
  const rows = (Array.isArray(partners) ? partners : [])
    .filter((partner) => partner?.dealType === "commission_per_ticket" && partner?.status !== "declined")
    .map((partner) => ({
      name: String(partner?.name || "").trim() || "Partner",
      pct: Math.min(100, Math.max(0, Number(partner?.terms?.commissionPct) || 0)),
    }))
    .filter((row) => row.pct > 0);
  if (!rows.length) return undefined;
  const highest = Math.max(...rows.map((row) => row.pct));
  if (highest < Math.max(0, Number(cashbackPct) || 0)) return undefined;
  if (rows.length === 1) return `Partner commission: ${rows[0].name} (${highest}%)`;
  return `Partner commission, highest rate (${highest}%)`;
}

/** "Good Soles", "Good Soles and Run X", "Good Soles, Run X and Club Y". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Total percentage claimed by partners out of ticket revenue. */
export function totalPartnerSharePct(partners: Array<{ dealType?: unknown; terms?: PartnerTerms | null }>): number {
  return (Array.isArray(partners) ? partners : [])
    .reduce((total, partner) => total + partnerSharePct(partner), 0);
}

/**
 * "1 T-shirt from Strong X per 1 person brought".
 *
 * A ratio rather than a threshold, because a fixed target does not scale: a
 * community that brings sixty people under a "15 attendees → 1 free ticket"
 * deal has earned one ticket and nothing else, which is not what either side
 * agreed. The reward is free text for the same reason — "20 T-shirts from
 * Strong X for 20 people" cannot be written in tickets.
 */
export function describeMilestoneRatio(terms: PartnerTerms | null | undefined): string {
  const per = Math.max(1, Math.floor(Number(terms?.milestoneAttendeeTarget) || 0));
  const quantity = Math.max(1, Math.floor(Number(terms?.milestoneRewardTickets) || 1));
  const reward = String(terms?.milestoneRewardDescription || "").trim();

  if (!Number(terms?.milestoneAttendeeTarget)) {
    return reward ? `${reward}, per person brought` : "Reward per person brought";
  }

  const rewardLabel = reward
    || `free ticket${quantity === 1 ? "" : "s"}`;
  return `${quantity} × ${rewardLabel} per ${per === 1 ? "person" : `${per} people`} brought`;
}

/**
 * What the ratio comes to at a given headcount — the preview line under the
 * two fields, and the figure the organiser is actually agreeing to.
 */
export function milestoneRewardAt(
  terms: PartnerTerms | null | undefined,
  peopleBrought: number,
): number {
  const per = Math.max(1, Math.floor(Number(terms?.milestoneAttendeeTarget) || 0));
  const quantity = Math.max(1, Math.floor(Number(terms?.milestoneRewardTickets) || 1));
  const heads = Math.max(0, Math.floor(Number(peopleBrought) || 0));
  return Math.floor(heads / per) * quantity;
}

/**
 * The key term, in one line, for the partner list row and the Split Deal
 * Preview. Deliberately terse — the row already carries the deal's name.
 */
export function partnerTermSummary(
  partner: { dealType?: unknown; terms?: PartnerTerms | null },
  currencySymbol = "€",
): string {
  const terms = partner?.terms || {};
  switch (partner?.dealType) {
    case "commission_per_ticket":
      return `${Number(terms.commissionPct || 0)}% of tickets sold through their own link, after discounts`;
    case "member_discount":
      return `${Number(terms.discountPct || 0)}% off tickets through their member link`;
    case "milestone_barter":
      return describeMilestoneRatio(terms);
    case "brand_barter":
      return terms.productDescription?.trim() || "Product for exposure";
    case "financial_sponsorship":
      return `${currencySymbol}${Number(terms.amount || 0).toFixed(2)} towards the event`;
    case "content_license": {
      const subtype = CONTENT_LICENSE_SUBTYPES.find((entry) => entry.id === terms.licenseSubtype);
      return subtype ? `${subtype.label} · content rights` : "Content rights";
    }
    default:
      return "";
  }
}

/**
 * What still has to be filled in before this entry can be saved.
 *
 * Returned as sentences rather than a boolean so the modal can say which field
 * it is waiting on. An entry that names no partner is the one case that is
 * always wrong, whatever the deal.
 */
export function validatePartnerEntry(entry: Partial<EventPartnerEntry>): string[] {
  const problems: string[] = [];
  if (!isPartnerType(entry.partnerType)) problems.push("Choose a partner type");
  if (!String(entry.name || "").trim()) problems.push("Name the partner");
  if (!isPartnerDealType(entry.dealType)) problems.push("Choose a deal type");
  // A restricted combination is blocked at the point of saving rather than
  // stripped on read: an entry saved before the restriction existed still has
  // to render on the event it belongs to, it just cannot be re-agreed.
  else if (!dealAvailableForPartnerType(entry.dealType, entry.partnerType)) {
    problems.push(
      `${partnerDealLabel(entry.dealType)} is not available for a ${partnerTypeLabel(entry.partnerType)} partner`,
    );
  }

  const terms = entry.terms || {};
  switch (entry.dealType) {
    case "commission_per_ticket":
      if (!(Number(terms.commissionPct) > 0 && Number(terms.commissionPct) <= 100)) problems.push("Enter a commission percentage above zero and at most 100");
      break;
    case "member_discount":
      if (!(Number(terms.discountPct) > 0 && Number(terms.discountPct) <= 100)) problems.push("Enter a member discount above zero and at most 100%");
      break;
    case "milestone_barter":
      if (!(Number(terms.milestoneAttendeeTarget) > 0)) problems.push("Enter how many people they have to bring");
      if (!(Number(terms.milestoneRewardTickets) > 0)) problems.push("Enter the reward quantity");
      break;
    case "brand_barter":
      if (!String(terms.productDescription || "").trim()) problems.push("Describe what the brand supplies");
      break;
    case "financial_sponsorship":
      if (!(Number(terms.amount) > 0)) problems.push("Enter the sponsorship amount");
      break;
    case "content_license":
      if (!terms.licenseSubtype) problems.push("Choose how the content is licensed");
      if (terms.licenseSubtype === "flat_fee" && !(Number(terms.amount) > 0)) {
        problems.push("Enter the flat fee for the licence");
      }
      break;
    default:
      break;
  }
  return problems;
}

function clampPct(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(100, Math.max(0, Math.round(parsed * 100) / 100));
}

function cleanText(value: unknown, max = 2000): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  return text.slice(0, max);
}

/**
 * Accept a partner entry from anywhere — a form, a draft row saved months ago,
 * a hand-written payload — and return something the rest of the system can rely
 * on, or null when it is not a partner entry at all.
 *
 * Unknown deal types are dropped rather than coerced: a partner silently
 * re-typed into Commission per Ticket would start taking a cut of tickets
 * nobody agreed to.
 */
export function sanitisePartnerEntry(input: any, index = 0): EventPartnerEntry | null {
  if (!input || typeof input !== "object") return null;
  if (!isPartnerType(input.partnerType) || !isPartnerDealType(input.dealType)) return null;

  const name = cleanText(input.name, 200);
  if (!name) return null;

  const rawTerms = input.terms && typeof input.terms === "object" ? input.terms : {};
  const terms: PartnerTerms = {};

  switch (input.dealType as PartnerDealTypeId) {
    case "member_discount":
      terms.discountPct = clampPct(rawTerms.discountPct);
      break;
    case "commission_per_ticket":
      terms.commissionPct = clampPct(rawTerms.commissionPct);
      terms.showInExperiencePool = rawTerms.showInExperiencePool === true;
      terms.assignedAffiliateId = cleanText(rawTerms.assignedAffiliateId, 64) ?? null;
      break;
    case "milestone_barter":
      terms.milestoneAttendeeTarget = Math.max(0, Math.floor(Number(rawTerms.milestoneAttendeeTarget) || 0));
      terms.milestoneRewardTickets = Math.max(1, Math.floor(Number(rawTerms.milestoneRewardTickets) || 1));
      terms.milestoneRewardDescription = cleanText(rawTerms.milestoneRewardDescription, 300);
      break;
    case "brand_barter":
      terms.productDescription = cleanText(rawTerms.productDescription);
      break;
    case "financial_sponsorship":
      terms.amount = Math.max(0, Number(rawTerms.amount) || 0);
      terms.currency = cleanText(rawTerms.currency, 8);
      break;
    case "content_license":
      terms.licenseSubtype = CONTENT_LICENSE_SUBTYPES
        .some((entry) => entry.id === rawTerms.licenseSubtype)
        ? (rawTerms.licenseSubtype as ContentLicenseSubtype)
        : undefined;
      terms.licenseScope = cleanText(rawTerms.licenseScope, 120);
      terms.licenseExpiresDays = Number.isFinite(Number(rawTerms.licenseExpiresDays))
        ? Math.max(0, Math.floor(Number(rawTerms.licenseExpiresDays)))
        : null;
      if (rawTerms.licenseSubtype === "flat_fee") {
        terms.amount = Math.max(0, Number(rawTerms.amount) || 0);
        terms.currency = cleanText(rawTerms.currency, 8);
      }
      break;
    default:
      break;
  }

  // Only a barter deal has a supply to point, so the field is stored only
  // where it means something. Anything unrecognised reads as `host` — the way
  // every barter deal written before this choice existed already behaved.
  if (partnerDealTier({ dealType: input.dealType, terms }) === "barter") {
    terms.barterAllocation = rawTerms.barterAllocation === "participants"
      ? "participants"
      : "host";
  }

  const notes = cleanText(rawTerms.notes, 1000);
  if (notes) terms.notes = notes;

  const status = PARTNER_STATUSES.has(String(input.status))
    ? (input.status as PartnerStatus)
    : "draft";

  return {
    id: cleanText(input.id, 64) || `partner-${index}-${Math.random().toString(36).slice(2, 10)}`,
    partnerType: input.partnerType,
    name,
    partnerUserId: cleanText(input.partnerUserId, 64) ?? null,
    email: cleanText(input.email, 254)?.toLowerCase() ?? null,
    source: input.source === "invite_link" ? "invite_link" : "platform",
    dealType: input.dealType,
    terms,
    status,
    inviteToken: cleanText(input.inviteToken, 64) ?? null,
    refCode: cleanText(input.refCode, 64) ?? null,
  };
}

/** The whole list, cleaned. Anything unrecognisable is dropped, never guessed at. */
export function sanitisePartnerEntries(input: unknown): EventPartnerEntry[] {
  const list = Array.isArray(input) ? input : [];
  return list
    .map((entry, index) => sanitisePartnerEntry(entry, index))
    .filter(Boolean) as EventPartnerEntry[];
}

/**
 * Does this partner commit a supply of something, rather than money or a
 * percentage? Barter is the only tier with a quantity behind it, and therefore
 * the only tier that can fund a reward somebody else hands out.
 */
export function partnerHasBarterSupply(
  partner: { dealType?: unknown; terms?: PartnerTerms | null } | null | undefined,
): boolean {
  if (!partner) return false;
  return partnerDealTier(partner) === "barter";
}

/** Where this partner's supply is pointed. `host` unless they say otherwise. */
export function partnerBarterAllocation(
  partner: { dealType?: unknown; terms?: PartnerTerms | null } | null | undefined,
): BarterAllocation {
  if (!partnerHasBarterSupply(partner)) return "host";
  return partner?.terms?.barterAllocation === "participants" ? "participants" : "host";
}

/**
 * May this partner's supply fund the Participant Referral Perk?
 *
 * Both halves matter. The deal has to be barter — there is no supply to draw
 * on otherwise — and the organiser has to have pointed it at participants,
 * because the same supply cannot also be paying the recruiting host.
 * A declined partner supplies nothing at all.
 */
export function partnerFundsParticipantPerk(
  partner: { dealType?: unknown; terms?: PartnerTerms | null; status?: unknown } | null | undefined,
): boolean {
  if (!partnerHasBarterSupply(partner)) return false;
  if (partner?.status === "declined") return false;
  return partnerBarterAllocation(partner) === "participants";
}

/**
 * Is there a Brand Barter partner whose product could double as the
 * Participant Referral Perk? Returns the first one, so the Partners step can
 * offer "use Beach Bar's product as the perk" instead of asking the organiser
 * to invent a reward they may not have.
 */
export function brandBarterPerkSource(
  partners: EventPartnerEntry[],
): EventPartnerEntry | null {
  return (Array.isArray(partners) ? partners : [])
    .find((partner) => partner.dealType === "brand_barter"
      && !!partner.terms?.productDescription?.trim()) || null;
}

/**
 * A URL-safe, unguessable token. Used for both the invite link and the ?ref=
 * attribution code — the same mechanism the Collab Idea post and the
 * Participant Referral Perk already use, reused rather than rebuilt.
 */
export function generatePartnerToken(length = 24): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  const cryptoObj: Crypto | undefined =
    typeof globalThis !== "undefined" ? (globalThis as any).crypto : undefined;

  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(length);
    cryptoObj.getRandomValues(bytes);
    for (let index = 0; index < length; index += 1) {
      token += alphabet[bytes[index] % alphabet.length];
    }
    return token;
  }

  for (let index = 0; index < length; index += 1) {
    token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return token;
}

/**
 * A handle a partner can recognise in a link — "goodsoles", not "a7f3c9".
 * Falls back to a token when the name has nothing usable in it.
 */
export function refCodeFromName(name: string, salt = ""): string {
  const slug = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 20);
  if (!slug) return generatePartnerToken(10);
  return salt ? `${slug}${salt}` : slug;
}

/**
 * The single-deal fields, derived from the partner list.
 *
 * `promotionDealType`, `influencerCommissionPct`, `promoterEnabled` and the
 * rest predate the Partners model, and the payout engine, the Experience Pool
 * and the promotion-deal handshake all still read them. Deriving them from the
 * list — rather than asking an organiser to keep two places in step — is what
 * lets the list be the only thing anyone edits.
 *
 * These fields support legacy event display and the public Experience Pool.
 * Each accepted partner's own promotion_deals row controls their actual rate;
 * the per-partner invitation flow owns all direct invitations.
 */
export type LegacyPromotionFields = {
  promotionDealType: PartnerDealTypeId | null;
  influencerPromotionEnabled: boolean;
  influencerCommissionPct: number;
  promotionMilestoneAttendeeTarget: number | null;
  promotionMilestoneRewardTickets: number;
  promotionBrandPitch: string;
  promotionSponsorshipAmount: number | null;
  promotionSelectedPartnerIds: string[];
  promotionExternalInvites: Array<{ id: string; email: string; name: string; website: string }>;
  /**
   * Null when no affiliate is on the event at all — the caller leaves the
   * event's pool visibility exactly as the organiser last set it, rather than
   * silently switching it off.
   */
  promoterEnabled: boolean | null;
};

export function deriveLegacyPromotionFields(partners: EventPartnerEntry[]): LegacyPromotionFields {
  const list = Array.isArray(partners) ? partners : [];
  const commissionPartner = list.find((partner) => partner.dealType === "commission_per_ticket");
  const first = commissionPartner || list[0] || null;
  const milestone = list.find((partner) => partner.dealType === "milestone_barter");
  const brand = list.find((partner) => partner.dealType === "brand_barter");
  const sponsorship = list.find((partner) => partner.dealType === "financial_sponsorship");

  return {
    // `content_license` has no legacy equivalent and nothing in the old engine
    // settles one, so an event whose only partner holds a content deal reports
    // no legacy deal type rather than a wrong one.
    promotionDealType: first && !["content_license", "member_discount"].includes(first.dealType) ? first.dealType : null,
    influencerPromotionEnabled: !!commissionPartner,
    influencerCommissionPct: commissionPartner ? Number(commissionPartner.terms?.commissionPct || 0) : 0,
    promotionMilestoneAttendeeTarget: milestone?.terms?.milestoneAttendeeTarget ?? null,
    promotionMilestoneRewardTickets: milestone?.terms?.milestoneRewardTickets ?? 1,
    promotionBrandPitch: brand?.terms?.productDescription || "",
    promotionSponsorshipAmount: sponsorship?.terms?.amount ?? null,
    // Modern partner entries are invited once, with their own terms and token.
    // Copying them into the single-deal lists sends a second, differently priced offer.
    promotionSelectedPartnerIds: [],
    promotionExternalInvites: [],
    promoterEnabled: commissionPartner ? commissionPartner.terms?.showInExperiencePool === true : null,
  };
}
