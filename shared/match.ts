/**
 * Match (Tim, points 79 and 79a; 14 Dec "Match first").
 *
 * One stack of cards for every kind of partner. What a person sees depends
 * on the role they use the app as (client/src/lib/appMode.ts):
 *
 *   As organiser (creator)   venues with their terms and open slots, brands,
 *                            promoters, collab ideas
 *   As venue                 communities and organisers, brands, collab ideas
 *                            looking for a venue
 *   As brand (sponsor)       communities and organisers, promoters, collab
 *                            ideas looking for a sponsor
 *   As promoter              events to promote, communities and organisers,
 *                            collab ideas looking for a promoter
 *
 * Swipe right is a match: the deal room opens with the chat, straight away.
 * Swipe left skips the card for good (stored on the server per person).
 * Starter ideas fill the stack when there are few real cards; "Use this idea"
 * opens the idea flow with its words filled in.
 *
 * Communities and organisers are the same records on Great (a creator
 * profile), so they are one card type.
 */

import { inCity, servesCity } from "./cities";

export type MatchCardType = "venue" | "community" | "brand" | "promoter" | "event" | "collab_idea";
export type MatchRole = "creator" | "venue_provider" | "sponsor" | "promoter" | "service_provider";

export const MATCH_CARD_TYPES: MatchCardType[] = ["venue", "community", "brand", "promoter", "event", "collab_idea"];

/** The word on a card. */
export const MATCH_TYPE_LABEL: Record<MatchCardType | "starter", string> = {
  venue: "Venue",
  community: "Community",
  brand: "Brand",
  promoter: "Promoter",
  event: "Event",
  collab_idea: "Collab idea",
  starter: "Starter idea",
};

/** The word on the filter. */
export const MATCH_FILTER_LABEL: Record<MatchCardType, string> = {
  venue: "Venues",
  community: "Communities",
  brand: "Brands",
  promoter: "Promoters",
  event: "Events",
  collab_idea: "Collab ideas",
};

const TYPES_BY_ROLE: Record<MatchRole, MatchCardType[]> = {
  creator: ["venue", "brand", "promoter", "collab_idea"],
  venue_provider: ["community", "brand", "collab_idea"],
  sponsor: ["community", "promoter", "collab_idea"],
  promoter: ["event", "community", "collab_idea"],
  service_provider: ["community", "collab_idea"],
};

/**
 * The role Match works for: the role in use when the account has it, else
 * the account's first business role. Admins match as organisers. Null for a
 * participant: Match is for businesses.
 */
export function matchRoleFor(mode: string | null | undefined, roles: readonly string[] | null | undefined): MatchRole | null {
  const list = roles ?? [];
  const isRole = (value: string | null | undefined): value is MatchRole =>
    !!value && Object.prototype.hasOwnProperty.call(TYPES_BY_ROLE, value);
  if (isRole(mode) && list.includes(mode)) return mode;
  if (mode === "admin" && list.includes("admin")) return "creator";
  for (const role of ["creator", "venue_provider", "sponsor", "promoter", "service_provider"] as MatchRole[]) {
    if (list.includes(role)) return role;
  }
  if (list.includes("admin")) return "creator";
  return null;
}

/** The card types a role sees, in the order of the filter. */
export function matchCardTypesFor(role: string | null | undefined): MatchCardType[] {
  if (!role) return [];
  if (role === "admin") return TYPES_BY_ROLE.creator;
  return TYPES_BY_ROLE[role as MatchRole] ?? [];
}

/**
 * A collab idea shows to a role when it still looks for that role's kind of
 * partner ("seeking" types on the idea: venue, sponsor, community, promoter,
 * service_provider, organizer).
 */
export function ideaSeekingTypesFor(role: string | null | undefined): string[] {
  switch (role) {
    case "venue_provider":
      return ["venue"];
    case "sponsor":
      return ["sponsor"];
    case "promoter":
      return ["promoter"];
    case "service_provider":
      return ["service_provider"];
    case "creator":
    case "admin":
      return ["community", "organizer", "organiser"];
    default:
      return [];
  }
}

export function ideaFitsRole(seeking: readonly string[] | null | undefined, role: string | null | undefined): boolean {
  const wanted = ideaSeekingTypesFor(role);
  return (seeking ?? []).some((type) => wanted.includes(type));
}

/**
 * Which cards belong in one city's stack (Tim, point 124).
 *
 *   Venues and events      only their own city: no Amsterdam venue in Barcelona
 *   Communities            their home city, plus the extra cities they added
 *   Brands and promoters   every city
 *   Collab ideas           their own city; an idea that names none fits anywhere
 *   Starter ideas          every city
 */
export function cardFitsCity(
  card: { type: MatchCardType | "starter"; city: string | null; extraCities?: string[] | null },
  city: string | null | undefined,
): boolean {
  switch (card.type) {
    case "venue":
    case "event":
      return inCity(card.city, city);
    case "community":
      return servesCity(card, city);
    case "collab_idea":
      return !card.city || inCity(card.city, city);
    default:
      return true;
  }
}

export type MatchFilter = "all" | MatchCardType;

export function matchFilterOptions(types: readonly MatchCardType[]): Array<{ id: MatchFilter; label: string }> {
  return [{ id: "all", label: "All" }, ...types.map((type) => ({ id: type, label: MATCH_FILTER_LABEL[type] }))];
}

export type MatchCard = {
  /** "venue:<id>": what a skip or a match is stored against. */
  key: string;
  type: MatchCardType | "starter";
  id: string;
  /** Who a match opens the room with. Null for a starter idea. */
  ownerId: string | null;
  title: string;
  /** "Venue · Barcelona" */
  kicker: string;
  /** Their own line: a tagline, a description. */
  about: string | null;
  photoUrl: string | null;
  city: string | null;
  /** Other cities a community also works in. */
  extraCities?: string[];
  /** A venue's usual terms, with amounts ("€25 per hour for the space"). */
  terms: string[];
  /** A venue's next open slots ("Sat 13 Dec · 10:00–12:00 · Morning flow"). */
  slots: string[];
  tags: string[];
  /** A collab idea that asks for several partners: "2 of 5 filled". */
  progress: { filled: number; total: number } | null;
  /** The venue approves each collab first: a match is a request until it says yes. */
  askMeFirst: boolean;
  /** The public page, for "See the page" in the detail. */
  href: string | null;
};

export type MatchCardsResponse = {
  role: MatchRole | null;
  types: MatchCardType[];
  cards: MatchCard[];
  /** Starter ideas that fill a short stack. Already left out when the stack is long. */
  starters: MatchCard[];
};

/** Fewer real cards than this and starter ideas fill the stack. */
export const MATCH_STARTER_FILL = 6;

export function matchKey(type: string, id: string): string {
  return `${type}:${id}`;
}

export function progressLabel(progress: MatchCard["progress"]): string | null {
  if (!progress || progress.total < 2) return null;
  return `${progress.filled} of ${progress.total} filled`;
}

/**
 * Mixes the types so the stack is not ten venues and then ten brands: one of
 * each type in turn, each type keeping its own order.
 */
export function interleaveCards<T extends { type: string }>(cards: readonly T[]): T[] {
  const queues = new Map<string, T[]>();
  for (const card of cards) {
    const queue = queues.get(card.type) ?? [];
    queue.push(card);
    queues.set(card.type, queue);
  }
  const out: T[] = [];
  let added = true;
  while (added) {
    added = false;
    queues.forEach((queue) => {
      const next = queue.shift();
      if (next) {
        out.push(next);
        added = true;
      }
    });
  }
  return out;
}

/** The stack for one filter: starters only fill "All" and "Collab ideas". */
export function cardsForFilter(response: Pick<MatchCardsResponse, "cards" | "starters"> | null | undefined, filter: MatchFilter): MatchCard[] {
  if (!response) return [];
  const real = filter === "all" ? response.cards : response.cards.filter((card) => card.type === filter);
  const starters = filter === "all" || filter === "collab_idea" ? response.starters : [];
  return [...real, ...starters];
}

/**
 * The first card in the chat after a match with a venue (point 79a(1)): the
 * venue's usual terms with the amounts, and its next open slots.
 */
export function usualTermsCard(input: { venueName: string; terms: readonly string[]; slots?: readonly string[] }): string | null {
  const terms = input.terms.filter(Boolean);
  const slots = (input.slots ?? []).filter(Boolean);
  if (!terms.length && !slots.length) return null;
  const parts: string[] = [];
  if (terms.length) parts.push(`Usual terms at ${input.venueName}:\n${terms.map((line) => `• ${line}`).join("\n")}`);
  if (slots.length) parts.push(`Open slots:\n${slots.map((line) => `• ${line}`).join("\n")}`);
  parts.push("We can change these for this collab here in the chat.");
  return parts.join("\n\n");
}

/** The line under the terms: a plain match, or a request for a venue that approves each collab first. */
export function matchOpeningLine(input: { requested: boolean; counterpartName: string }): string {
  return input.requested
    ? `Match request: ${input.counterpartName} approves each collab first. Say hello here meanwhile.`
    : "New match. Say hello and agree how you work together.";
}

/** What "Use this idea" hands to the idea flow: /create-experience?start=idea&title=…&about=… */
export function starterIdeaHref(card: Pick<MatchCard, "title" | "about">): string {
  const params = new URLSearchParams();
  params.set("title", card.title.slice(0, 120));
  if (card.about) params.set("about", card.about.slice(0, 280));
  return `/create-experience?start=idea&${params.toString()}`;
}
