import { z } from "zod";
import { inCity, normalizeCityName } from "./cities";
import { safeImageUrl } from "./imageUrl";
import { OTHER_ID, PARTNER_CATEGORIES, PROMOTER_TYPES, sanitiseCategories } from "./partnerTaxonomy";

/**
 * Growth managers (Tim, 21 Dec, point 123): they set up venues, communities and
 * promoters in their cities, and hand each one over to its owner. No payouts,
 * no bookings, no accounts of people who already run their own page.
 */

export const LISTING_KINDS = ["venue", "community", "promoter"] as const;
export type ListingKind = (typeof LISTING_KINDS)[number];

export const LISTING_KIND_WORD: Record<ListingKind, string> = { venue: "Venue", community: "Community", promoter: "Promoter" };

/** The role an account gets when it takes a page of this kind over. */
export const LISTING_ROLE = { venue: "venue_provider", community: "creator", promoter: "promoter" } as const;

/** Where the new owner lands after taking the page over. */
export const LISTING_HOME: Record<ListingKind, string> = { venue: "/venue-dashboard", community: "/creator-dashboard", promoter: "/promoter" };

/** What the Partners page shows for one venue, community or promoter. */
export type PartnerRow = {
  key: string;
  kind: ListingKind;
  /** Set only for a page a growth manager made. */
  listingId: string | null;
  venueId: string | null;
  name: string;
  city: string | null;
  photoUrl: string | null;
  status: "draft" | "review" | "live" | "rejected";
  /** Nobody has taken it over yet, so a growth manager may still edit it. */
  unclaimed: boolean;
  ownerName: string | null;
  setUpBy: string | null;
  /** Only on an unclaimed page. */
  contactEmail: string | null;
  invitedAt: string | null;
  claimPath: string | null;
  publicPath: string | null;
  createdAt: string | null;
};

export function claimPath(token: string): string {
  return `/claim/${token}`;
}

/** True when one of these cities is the listing's city. */
export function coversCity(cities: readonly string[], city: string | null | undefined): boolean {
  return !!normalizeCityName(city) && cities.some((name) => inCity(city, name));
}

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).optional().nullable().transform((value) => value || null);

/** A web address typed with or without https://. Anything that is not one is refused. */
export function webAddress(value: string | null | undefined): string | null | undefined {
  const typed = (value ?? "").trim();
  if (!typed) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".") || /\s/.test(typed)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

const emailField = z.string().trim().toLowerCase().email("Check the email address");

/** The fields of a new page, or of a community or promoter being edited. */
export const listingInputSchema = z
  .object({
    kind: z.enum(LISTING_KINDS),
    name: text(120).min(2, "Fill in the name"),
    city: text(120).min(1, "Choose the city"),
    contactEmail: z.union([z.literal(""), emailField]).optional().nullable().transform((value) => value || null),
    venueType: z.enum(["daytime", "multi_day"]).optional(),
    bio: optionalText(2000),
    photoUrl: z.string().optional().nullable().transform((value) => safeImageUrl(value)),
    link: optionalText(500),
    category: optionalText(60),
    categoryOther: optionalText(120),
    promoterType: optionalText(60),
    promoterTypeOther: optionalText(120),
  })
  .superRefine((input, ctx) => {
    const say = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (input.link && !webAddress(input.link)) say("link", "Check the website or Instagram link");
    if (input.kind === "venue") return;
    if ((input.bio ?? "").length < 10) say("bio", "Write a short description, at least 10 characters");
    if (!input.category || !PARTNER_CATEGORIES.some((option) => option.id === input.category)) say("category", "Choose a category");
    else if (input.category === OTHER_ID && !input.categoryOther) say("categoryOther", "Say which category");
    if (input.kind === "promoter") {
      if (!input.promoterType || !PROMOTER_TYPES.some((option) => option.id === input.promoterType)) say("promoterType", "Choose what kind of promoter this is");
      else if (input.promoterType === OTHER_ID && !input.promoterTypeOther) say("promoterTypeOther", "Say what kind of promoter this is");
    }
  })
  .transform((input) => ({
    ...input,
    city: normalizeCityName(input.city) ?? input.city,
    link: webAddress(input.link) ?? null,
    category: sanitiseCategories([input.category])[0] ?? null,
    categoryOther: input.category === OTHER_ID ? input.categoryOther : null,
    promoterTypeOther: input.promoterType === OTHER_ID ? input.promoterTypeOther : null,
  }));
export type ListingInput = z.infer<typeof listingInputSchema>;

export const handoverEmailSchema = z.object({ email: emailField });

/** Someone who may set up partners, and where. */
export const growthManagerInputSchema = z.object({
  email: emailField,
  name: optionalText(120),
  cities: z.array(z.string()).transform((values) => {
    const names = values.map((value) => normalizeCityName(value)).filter((value): value is string => !!value);
    return Array.from(new Set(names)).slice(0, 20);
  }).refine((values) => values.length > 0, "Choose at least one city"),
});
