/**
 * Collab board as cards (Tim, point 9; board ST3).
 *
 * Venues see communities as cards, communities see places as cards, each with
 * one "Request" that opens a pre-filled request. The request is a deal room
 * (POST /api/deal-rooms, subject "open_event" on the venue): the same place
 * every other collab conversation lives, so nothing new to learn or watch.
 *
 * Only what each side put on its public profile is shown: a name, a picture,
 * a city and what they offer or look for. Never contact details.
 */

import { categoryLabel, formatQuietSlots, needLabels } from "./partnerTaxonomy";

export type CommunityCard = {
  kind: "community";
  /** The community's account: who the request goes to. */
  userId: string;
  name: string;
  initials: string;
  photoUrl: string | null;
  city: string | null;
  /** "Running club", from their category. */
  what: string | null;
  /** Their own line, or what they look for. */
  looksFor: string | null;
  tags: string[];
};

export type PlaceCard = {
  kind: "place";
  venueId: string;
  /** The venue owner's account: who the request goes to. */
  userId: string;
  name: string;
  initials: string;
  photoUrl: string | null;
  area: string | null;
  city: string | null;
  slug: string | null;
  /** "Mon mornings, Sat mornings, up to 30 people" */
  when: string | null;
  /** What the place gives: "Space + coffee", "10% off for groups over 20". */
  offers: string[];
};

export function initialsOf(name: string): string {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

export function toCommunityCard(row: {
  userId: string;
  displayName: string;
  profilePhoto?: string | null;
  city?: string | null;
  location?: string | null;
  tagline?: string | null;
  category?: string | null;
  categoryOther?: string | null;
  lookingFor?: string[] | null;
  lookingForOther?: string | null;
  openToPerks?: boolean | null;
}): CommunityCard {
  const needs = needLabels(row.lookingFor ?? [], row.lookingForOther);
  const what = row.category ? categoryLabel(row.category, row.categoryOther) || null : null;
  const tags = [
    ...needs.map((need) => `Looks for: ${need.toLowerCase()}`),
    ...(row.openToPerks ? ["Open to perks"] : []),
  ].slice(0, 3);
  return {
    kind: "community",
    userId: row.userId,
    name: row.displayName,
    initials: initialsOf(row.displayName),
    photoUrl: row.profilePhoto || null,
    city: row.city || row.location || null,
    what,
    looksFor: row.tagline?.trim() || (needs.length ? `Looks for ${needs.join(", ").toLowerCase()}` : null),
    tags,
  };
}

export function toPlaceCard(row: {
  id: string;
  createdBy: string | null;
  name: string;
  slug?: string | null;
  city?: string | null;
  friendlyAddress?: string | null;
  logoUrl?: string | null;
  coverImageUrl?: string | null;
  capacity?: number | null;
  standingCapacity?: number | null;
  quietSlots?: string[] | null;
  openToPerks?: boolean | null;
  addonCatalog?: Array<{ name?: string; groupDiscountNote?: string; active?: boolean }> | null;
  preferredGroupMax?: number | null;
}): PlaceCard | null {
  if (!row.createdBy) return null;
  const people = row.preferredGroupMax || row.standingCapacity || row.capacity || null;
  const slots = formatQuietSlots(row.quietSlots ?? [], 3);
  const when = [slots, people ? `up to ${people} people` : ""].filter(Boolean).join(", ") || null;
  const addons = (row.addonCatalog ?? []).filter((addon) => addon && addon.active !== false);
  const offers = [
    "Space",
    ...addons.slice(0, 2).map((addon) => String(addon.name ?? "").trim()).filter(Boolean),
    ...addons.map((addon) => String(addon.groupDiscountNote ?? "").trim()).filter(Boolean).slice(0, 1),
    ...(row.openToPerks ? ["Open to perks"] : []),
  ];
  return {
    kind: "place",
    venueId: row.id,
    userId: row.createdBy,
    name: row.name,
    initials: initialsOf(row.name),
    photoUrl: row.coverImageUrl || row.logoUrl || null,
    area: row.friendlyAddress || null,
    city: row.city || null,
    slug: row.slug || null,
    when,
    offers: Array.from(new Set(offers)).slice(0, 4),
  };
}

/** The pre-filled request: the other side's offer is the starting point (board ST3). */
export function requestMessage(input: {
  to: string;
  fromName: string | null;
  direction: "community_to_place" | "place_to_community";
  moment?: string | null;
}): string {
  const from = input.fromName?.trim();
  const when = input.moment?.trim() ? ` ${input.moment.trim()} would suit us.` : "";
  if (input.direction === "community_to_place") {
    return `Hi ${input.to}, we are ${from || "a community"} and would love to bring our group to your place.${when} Happy to work out the details here.`;
  }
  return `Hi ${input.to}, we are ${from || "a venue"} and would love to host your group.${when} Happy to work out the details here.`;
}

/** The deal room body for a one-tap request. Subject is always the venue. */
export function dealRoomRequestBody(input: {
  place: { venueId: string; name: string; userId: string };
  community: { name: string; userId: string };
  direction: "community_to_place" | "place_to_community";
  message: string;
}) {
  const counterpartId = input.direction === "community_to_place" ? input.place.userId : input.community.userId;
  return {
    subjectType: "open_event",
    subjectId: input.place.venueId,
    venueId: input.place.venueId,
    counterpartId,
    title: `Collab: ${input.community.name} at ${input.place.name}`.slice(0, 200),
    message: input.message.trim().slice(0, 2000),
  };
}
