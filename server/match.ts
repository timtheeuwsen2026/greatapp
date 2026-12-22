import type { Express } from "express";
import { and, asc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import {
  collabIdeas,
  creatorProfiles,
  dealRoomMessages,
  dealRoomReads,
  dealRooms,
  experiences,
  matchDecisions,
  promoterProfiles,
  sponsorProfiles,
  users,
  venueOpenSlots,
  venues,
} from "@shared/schema";
import {
  MATCH_CARD_TYPES,
  MATCH_STARTER_FILL,
  cardFitsCity,
  ideaFitsRole,
  interleaveCards,
  matchCardTypesFor,
  matchKey,
  matchOpeningLine,
  matchRoleFor,
  usualTermsCard,
  type MatchCard,
  type MatchCardType,
  type MatchCardsResponse,
  type MatchRole,
} from "@shared/match";
import { usualTermLines } from "@shared/venueUsualTerms";
import { toCommunityCard } from "@shared/collabBoardCards";
import { isLivePromotableEvent, type LiveEventCandidate } from "@shared/promoteEvents";
import { brandProfileWords } from "@shared/partnerProfiles";
import { categoryLabel } from "@shared/partnerTaxonomy";
import { openPartnerTypes } from "@shared/invitedSlotHold";
import { SLOT_SERIES_WINDOW_WEEKS, addDays, formatSlotDay, formatSlotTime, slotIsCurrent, slotIsExpired, upcomingSlotDates, withClosedDays } from "@shared/venueOpenSlots";
import { withDateExceptions } from "./slotDates";
import { blockedDays, cityNow } from "./slotBookings";
import { dealRoomHref } from "@shared/dealThreads";
import { ensureDealRoomRow, tellAboutDeal } from "./dealThreads";
import { rolesForUser } from "./accountRoles";
import { DEFAULT_CITY, cityOfEvent } from "@shared/cities";

/**
 * Match (Tim, 14 Dec; points 79 and 79a). The cards, a skip, and a match.
 *
 *   GET  /api/match/cards?role=&city=  the stack for the role in use, in the city in use (point 124)
 *   POST /api/match/skip {type, id}    the card does not come back for this person
 *   POST /api/match {type, id, role}   opens (or reopens) the deal room: {roomId}
 *   POST /api/match/rooms/:id/answer   a venue with "Ask me first" accepts or declines
 *
 * A match opens a deal room straight away, with the chat open. There is no
 * form before it. When a venue is part of the match, its usual terms (with
 * the amounts) and its next open slots are the first card in the chat.
 *
 * A deal room has exactly two sides, so a match is one room per pair and
 * subject: per venue for a venue, per event for an event, per idea for a
 * collab idea, and one room per pair for everyone else. Matching again
 * reopens the same room.
 */

export class MatchError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The venue in a match: whose terms arrive as the first card. */
export type MatchVenue = {
  id: string;
  name: string;
  ownerId: string;
  terms: string[];
  slots: string[];
  askMeFirst: boolean;
};

/** What a card points at, as the match needs it. */
export type MatchTarget = {
  type: MatchCardType;
  id: string;
  /** Who the room opens with. */
  ownerId: string;
  ownerRole: string | null;
  ownerName: string;
  subjectType: "match" | "collab_idea";
  subjectId: string;
  /** Neutral, both sides read it: "Raro Coffee × Good Soles Run Club". */
  title: string;
  venue: MatchVenue | null;
};

export type MatchRoomRow = {
  id: string;
  initiatorId: string;
  counterpartId: string;
  matchStatus: string | null;
  status: string | null;
};

export type MatchLine = { senderId: string | null; kind: "message" | "system"; body: string };

/** Everything a match reads and writes, so the rules can be tested without a database. */
export interface MatchStore {
  resolveTarget(input: { userId: string; role: MatchRole; type: MatchCardType; id: string }): Promise<MatchTarget | null>;
  findRoom(subjectType: string, subjectId: string, userA: string, userB: string): Promise<MatchRoomRow | null>;
  openRoom(input: {
    subjectType: "match" | "collab_idea";
    subjectId: string;
    initiatorId: string;
    initiatorRole: string | null;
    counterpartId: string;
    counterpartRole: string | null;
    title: string;
    venueId: string | null;
    note: string | null;
    matchStatus: "requested" | null;
    lines: MatchLine[];
  }): Promise<{ room: MatchRoomRow; created: boolean }>;
  setMatchStatus(roomId: string, status: "accepted" | "declined", line: MatchLine): Promise<void>;
  recordDecision(userId: string, cardType: string, cardId: string, decision: "skip" | "match", roomId?: string | null): Promise<void>;
  recordIdeaInterest(ideaId: string, userId: string, role: string | null): Promise<void>;
  displayName(userId: string, role: string | null): Promise<string>;
  notify(notice: { userId: string; key: string; title: string; body: string; link: string }): Promise<void>;
  rolesOf(userId: string): Promise<string[]>;
  loadRoom(roomId: string): Promise<MatchRoomRow | null>;
}

export type MatchResult = { roomId: string; created: boolean; requested: boolean };

/**
 * Swipe right. Refuses matching yourself; matching again returns the same
 * room. A venue with "Ask me first" gets a request it accepts in the room.
 */
export async function performMatch(
  input: { userId: string | null | undefined; role?: string | null; type: string; id: string },
  store: MatchStore,
): Promise<MatchResult> {
  const userId = input.userId;
  if (!userId) throw new MatchError(401, "Not authenticated");
  const type = String(input.type || "") as MatchCardType;
  const id = String(input.id || "").trim();
  if (!MATCH_CARD_TYPES.includes(type) || !id) throw new MatchError(400, "Choose a card to match with");

  const role = matchRoleFor(input.role ?? null, await store.rolesOf(userId));
  if (!role) throw new MatchError(403, "Match is for organisers, venues, brands and promoters");
  if (!matchCardTypesFor(role).includes(type)) throw new MatchError(400, "That card is not in your Match");

  const target = await store.resolveTarget({ userId, role, type, id });
  if (!target) throw new MatchError(404, "That card is no longer on Match");
  if (target.ownerId === userId) throw new MatchError(400, "This one is yours");

  const existing = await store.findRoom(target.subjectType, target.subjectId, userId, target.ownerId);
  if (existing) {
    // They asked first and this side has "Ask me first": a match back is a yes.
    if (existing.matchStatus === "requested" && existing.counterpartId === userId) {
      await store.setMatchStatus(existing.id, "accepted", { senderId: userId, kind: "system", body: "accepted the match." });
    }
    await store.recordDecision(userId, type, id, "match", existing.id);
    return { roomId: existing.id, created: false, requested: existing.matchStatus === "requested" && existing.counterpartId !== userId };
  }

  const venue = target.venue;
  // Only the side that is matched with needs to say yes: a venue swiping on a
  // community started it itself.
  const requested = !!venue && venue.askMeFirst && venue.ownerId === target.ownerId;
  const lines: MatchLine[] = [];
  const terms = venue ? usualTermsCard({ venueName: venue.name, terms: venue.terms, slots: venue.slots }) : null;
  if (venue && terms) lines.push({ senderId: venue.ownerId, kind: "message", body: terms });
  lines.push({ senderId: null, kind: "system", body: matchOpeningLine({ requested, counterpartName: target.ownerName }) });

  const myName = await store.displayName(userId, role);
  const { room, created } = await store.openRoom({
    subjectType: target.subjectType,
    subjectId: target.subjectId,
    initiatorId: userId,
    initiatorRole: role,
    counterpartId: target.ownerId,
    counterpartRole: target.ownerRole,
    title: target.title,
    venueId: venue?.id ?? null,
    note: venue && venue.terms.length ? venue.terms.join(" · ") : null,
    matchStatus: requested ? "requested" : null,
    lines,
  });
  if (target.type === "collab_idea") await store.recordIdeaInterest(target.id, userId, role);
  await store.recordDecision(userId, type, id, "match", room.id);
  if (created) {
    await store.notify({
      userId: target.ownerId,
      key: `match:${room.id}`,
      title: requested ? `Match request from ${myName}` : `New match: ${myName}`,
      body: target.title,
      link: dealRoomHref(room.id),
    });
  }
  return { roomId: room.id, created, requested: room.matchStatus === "requested" };
}

/** "Ask me first": the venue's answer to a match request, in the room. */
export async function answerMatchRequest(
  input: { userId: string | null | undefined; roomId: string; accept: boolean },
  store: MatchStore,
): Promise<{ matchStatus: "accepted" | "declined" }> {
  if (!input.userId) throw new MatchError(401, "Not authenticated");
  const room = await store.loadRoom(input.roomId);
  if (!room) throw new MatchError(404, "Deal room not found");
  if (room.initiatorId !== input.userId && room.counterpartId !== input.userId) {
    throw new MatchError(403, "This deal room is not yours");
  }
  if (room.matchStatus !== "requested") throw new MatchError(409, "There is no match request to answer here");
  if (room.counterpartId !== input.userId) throw new MatchError(403, "The other side answers this request");
  const status = input.accept ? "accepted" : "declined";
  await store.setMatchStatus(room.id, status, {
    senderId: input.userId,
    kind: "system",
    body: input.accept ? "accepted the match." : "declined the match.",
  });
  const name = await store.displayName(input.userId, null);
  await store.notify({
    userId: room.initiatorId,
    key: `match-answer:${room.id}`,
    title: input.accept ? `${name} accepted your match` : `${name} declined your match`,
    body: input.accept ? "Your deal room is open." : "Nothing more to do here.",
    link: dealRoomHref(room.id),
  });
  return { matchStatus: status };
}

// ── The database side ──────────────────────────────────────────────────────

const notTestAccount = () => or(isNull(users.testAccount), eq(users.testAccount, false));

function personName(user: any): string {
  return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || "Partner";
}

/** Published slots of approved venues that still have a day to come, per venue. */
async function openSlotsByVenue(venueIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!venueIds.length) return out;
  const rows = await db
    .select()
    .from(venueOpenSlots)
    .where(and(inArray(venueOpenSlots.venueId, venueIds), eq(venueOpenSlots.status, "published")))
    .orderBy(asc(venueOpenSlots.startsOn))
    .limit(2000);
  // Barcelona's day and clock, as a booking is checked: a time that has begun
  // or is past its booking cut-off is not offered (122.3).
  const now = cityNow();
  const today = now.day;
  const live = rows.filter((slot: any) => slotIsCurrent(slot, today) && !slotIsExpired(slot, now.at));
  // Cancelled and changed dates (point 122.2), applied by upcomingSlotDates.
  const dated = await withDateExceptions(live, today);
  // Days the venue closed (a block, an accepted deal, its own calendar) are
  // not offered either, as on the venue page: booking them is refused.
  const until = addDays(today, SLOT_SERIES_WINDOW_WEEKS * 7 + 7 * 53);
  const ids = Array.from(new Set(dated.map((slot: any) => slot.venueId as string)));
  const closed = new Map(await Promise.all(ids.map(async (id) => [id, await blockedDays(id, today, until)] as const)));
  const byVenue = new Map<string, any[]>();
  for (const open of dated) {
    const slot = withClosedDays(open as any, closed.get((open as any).venueId) ?? []);
    const list = byVenue.get(slot.venueId) ?? [];
    list.push(slot);
    byVenue.set(slot.venueId, list);
  }
  byVenue.forEach((slots, venueId) => {
    out.set(venueId, upcomingSlotDates(slots as any, today, 3, now.clock).map(({ slot, day }) =>
      `${formatSlotDay(day)} · ${formatSlotTime(slot)} · ${slot.title}`));
  });
  return out;
}

const VENUE_COLUMNS = {
  id: venues.id,
  name: venues.name,
  slug: venues.slug,
  city: venues.city,
  createdBy: venues.createdBy,
  coverImageUrl: venues.coverImageUrl,
  logoUrl: venues.logoUrl,
  description: venues.description,
  usualTerms: venues.usualTerms,
  askMeFirst: venues.askMeFirst,
};

function publicVenueWhere() {
  return and(eq(venues.approved, true), isNull(venues.archivedAt));
}

async function loadVenue(venueId: string): Promise<MatchVenue & { row: any } | null> {
  const [row] = await db.select(VENUE_COLUMNS).from(venues).where(and(eq(venues.id, venueId), publicVenueWhere())).limit(1);
  if (!row?.createdBy) return null;
  const slots = await openSlotsByVenue([row.id]);
  return {
    id: row.id,
    name: row.name,
    ownerId: row.createdBy,
    terms: usualTermLines(row.usualTerms as any),
    slots: slots.get(row.id) ?? [],
    askMeFirst: !!row.askMeFirst,
    row,
  };
}

/** The venue a venue owner matches as: its first public venue. */
async function ownVenue(userId: string): Promise<MatchVenue | null> {
  const [row] = await db
    .select({ id: venues.id })
    .from(venues)
    .where(and(eq(venues.createdBy, userId), publicVenueWhere()))
    .orderBy(asc(venues.createdAt))
    .limit(1);
  if (!row) return null;
  const venue = await loadVenue(row.id);
  if (!venue) return null;
  const { row: _row, ...rest } = venue;
  return rest;
}

/** The name a partner is known by: community, brand or promoter name, else the person. */
async function nameOf(userId: string, role: string | null): Promise<string> {
  const [user] = await db.select({ firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, userId)).limit(1);
  const lookups: Array<() => Promise<string | null | undefined>> = [];
  const creator = async () => (await db.select({ name: creatorProfiles.displayName }).from(creatorProfiles).where(eq(creatorProfiles.userId, userId)).limit(1))[0]?.name;
  const sponsor = async () => (await db.select({ name: sponsorProfiles.displayName }).from(sponsorProfiles).where(eq(sponsorProfiles.userId, userId)).limit(1))[0]?.name;
  const promoter = async () => (await db.select({ name: promoterProfiles.displayName }).from(promoterProfiles).where(eq(promoterProfiles.userId, userId)).limit(1))[0]?.name;
  const venue = async () => (await db.select({ name: venues.name }).from(venues).where(and(eq(venues.createdBy, userId), publicVenueWhere())).limit(1))[0]?.name;
  if (role === "venue_provider") lookups.push(venue);
  if (role === "sponsor") lookups.push(sponsor);
  if (role === "promoter") lookups.push(promoter);
  lookups.push(creator, sponsor, promoter);
  for (const lookup of lookups) {
    const name = String((await lookup().catch(() => null)) ?? "").trim();
    if (name) return name;
  }
  return personName(user);
}

function cardRoleOf(type: MatchCardType): string {
  switch (type) {
    case "venue":
      return "venue_provider";
    case "brand":
      return "sponsor";
    case "promoter":
      return "promoter";
    default:
      return "creator";
  }
}

export const drizzleMatchStore: MatchStore = {
  async rolesOf(userId) {
    const [user] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return [];
    return rolesForUser(user, user.role === "admin");
  },

  async resolveTarget({ userId, role, type, id }) {
    if (type === "venue") {
      const venue = await loadVenue(id);
      if (!venue) return null;
      const { row: _row, ...matchVenue } = venue;
      const mine = await nameOf(userId, role);
      return {
        type, id,
        ownerId: venue.ownerId,
        ownerRole: "venue_provider",
        ownerName: venue.name,
        subjectType: "match",
        subjectId: matchKey("venue", venue.id),
        title: `${venue.name} × ${mine}`,
        venue: matchVenue,
      };
    }
    if (type === "event") {
      const [event] = await db
        .select({ id: experiences.id, title: experiences.title, creatorId: experiences.creatorId, status: experiences.status })
        .from(experiences)
        .where(eq(experiences.id, id))
        .limit(1);
      if (!event?.creatorId || !["approved", "published"].includes(String(event.status))) return null;
      return {
        type, id,
        ownerId: event.creatorId,
        ownerRole: "creator",
        ownerName: await nameOf(event.creatorId, "creator"),
        subjectType: "match",
        subjectId: matchKey("event", event.id),
        title: event.title || "Event",
        venue: null,
      };
    }
    if (type === "collab_idea") {
      const idea: any = await storage.getCollabIdea(id);
      if (!idea || idea.isStarter || idea.status !== "open" || idea.listed === false) return null;
      const seeking = idea.seekingPartnerTypes?.length ? idea.seekingPartnerTypes : [idea.seekingPartnerType].filter(Boolean);
      const invites = await storage.getCollabIdeaInvitesForIdeas([idea.id]);
      if (!openPartnerTypes(seeking, invites.get(idea.id) ?? [], idea.estimatedStart).length) {
        throw new MatchError(409, "Every partner this idea asked for is taken or invited. Check back in a few days.");
      }
      // A venue answering an idea brings its venue and its terms.
      const venue = role === "venue_provider" ? await ownVenue(userId) : null;
      return {
        type, id,
        ownerId: idea.posterId,
        ownerRole: idea.posterRole ?? null,
        ownerName: await nameOf(idea.posterId, idea.posterRole ?? null),
        subjectType: "collab_idea",
        subjectId: idea.id,
        title: idea.title,
        venue,
      };
    }
    // A community, a brand or a promoter: the account itself.
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    if (!user) return null;
    const ownerRole = cardRoleOf(type);
    const [theirs, mine] = await Promise.all([nameOf(id, ownerRole), nameOf(userId, role)]);
    // A venue matching brings its venue: one room per venue and pair, the
    // same room the other side opens by matching the venue.
    const venue = role === "venue_provider" ? await ownVenue(userId) : null;
    return {
      type, id,
      ownerId: user.id,
      ownerRole,
      ownerName: theirs,
      subjectType: "match",
      subjectId: venue ? matchKey("venue", venue.id) : "partners",
      title: venue ? `${venue.name} × ${theirs}` : `${mine} × ${theirs}`,
      venue,
    };
  },

  async findRoom(subjectType, subjectId, userA, userB) {
    const [room] = await db
      .select({ id: dealRooms.id, initiatorId: dealRooms.initiatorId, counterpartId: dealRooms.counterpartId, matchStatus: dealRooms.matchStatus, status: dealRooms.status })
      .from(dealRooms)
      .where(and(
        eq(dealRooms.subjectType, subjectType as any),
        eq(dealRooms.subjectId, subjectId),
        or(
          and(eq(dealRooms.initiatorId, userA), eq(dealRooms.counterpartId, userB)),
          and(eq(dealRooms.initiatorId, userB), eq(dealRooms.counterpartId, userA)),
        ),
      ))
      .limit(1);
    return room ?? null;
  },

  async loadRoom(roomId) {
    const [room] = await db
      .select({ id: dealRooms.id, initiatorId: dealRooms.initiatorId, counterpartId: dealRooms.counterpartId, matchStatus: dealRooms.matchStatus, status: dealRooms.status })
      .from(dealRooms)
      .where(eq(dealRooms.id, roomId))
      .limit(1);
    return room ?? null;
  },

  async openRoom(input) {
    const { room, created } = await ensureDealRoomRow({
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      initiatorId: input.initiatorId,
      counterpartId: input.counterpartId,
      initiatorRole: input.initiatorRole,
      counterpartRole: input.counterpartRole,
      title: input.title,
      venueId: input.venueId,
      currentTerms: input.note ? { note: input.note } : {},
    } as any);
    if (!created) {
      return { room: { id: room.id, initiatorId: room.initiatorId, counterpartId: room.counterpartId, matchStatus: room.matchStatus ?? null, status: room.status ?? null }, created };
    }
    // The terms first, then the line under them, a moment apart so they keep their order.
    const start = Date.now();
    let last = new Date(start);
    for (let index = 0; index < input.lines.length; index += 1) {
      const line = input.lines[index];
      last = new Date(start + index + 1);
      await db.insert(dealRoomMessages).values({
        roomId: room.id,
        senderId: line.senderId,
        kind: line.kind,
        body: line.body,
        createdAt: last,
      });
    }
    await db
      .update(dealRooms)
      .set({ matchStatus: input.matchStatus, lastMessageAt: last, updatedAt: last })
      .where(eq(dealRooms.id, room.id));
    // The person who matched has seen it all; the other side gets a blue dot.
    await db
      .insert(dealRoomReads)
      .values({ roomId: room.id, userId: input.initiatorId, lastReadAt: new Date(last.getTime() + 1) })
      .onConflictDoUpdate({ target: [dealRoomReads.roomId, dealRoomReads.userId], set: { lastReadAt: new Date(last.getTime() + 1) } });
    return {
      room: { id: room.id, initiatorId: room.initiatorId, counterpartId: room.counterpartId, matchStatus: input.matchStatus, status: room.status ?? null },
      created,
    };
  },

  async setMatchStatus(roomId, status, line) {
    const now = new Date();
    await db.insert(dealRoomMessages).values({ roomId, senderId: line.senderId, kind: line.kind, body: line.body, createdAt: now });
    await db
      .update(dealRooms)
      .set({
        matchStatus: status,
        lastMessageAt: now,
        updatedAt: now,
        ...(status === "declined" ? { status: "closed" as const } : {}),
      })
      .where(eq(dealRooms.id, roomId));
    if (line.senderId) {
      await db
        .insert(dealRoomReads)
        .values({ roomId, userId: line.senderId, lastReadAt: now })
        .onConflictDoUpdate({ target: [dealRoomReads.roomId, dealRoomReads.userId], set: { lastReadAt: now } });
    }
  },

  async recordDecision(userId, cardType, cardId, decision, roomId = null) {
    await db
      .insert(matchDecisions)
      .values({ userId, cardType, cardId, decision, roomId: roomId ?? null })
      .onConflictDoUpdate({
        target: [matchDecisions.userId, matchDecisions.cardType, matchDecisions.cardId],
        set: { decision, roomId: roomId ?? null, createdAt: new Date() },
      });
  },

  async recordIdeaInterest(ideaId, userId, role) {
    await storage.recordCollabInterest({ ideaId, responderId: userId, responderRole: role, message: null });
  },

  displayName: nameOf,

  async notify(notice) {
    await tellAboutDeal({
      userId: notice.userId,
      noticeKey: notice.key,
      kind: "deal_message",
      title: notice.title,
      body: notice.body,
      link: notice.link,
    });
  },
};

// ── The stack ──────────────────────────────────────────────────────────────

async function venueCards(userId: string): Promise<MatchCard[]> {
  const rows = await db
    .select(VENUE_COLUMNS)
    .from(venues)
    .where(and(publicVenueWhere(), ne(venues.createdBy, userId)))
    .limit(300);
  const slots = await openSlotsByVenue(rows.map((row) => row.id));
  const cards = rows.filter((row) => !!row.createdBy).map((row): MatchCard => ({
    key: matchKey("venue", row.id),
    type: "venue",
    id: row.id,
    ownerId: row.createdBy!,
    title: row.name,
    kicker: ["Venue", row.city].filter(Boolean).join(" · "),
    about: row.description ? String(row.description).slice(0, 280) : null,
    photoUrl: row.coverImageUrl || row.logoUrl || null,
    city: row.city ?? null,
    terms: usualTermLines(row.usualTerms as any),
    slots: slots.get(row.id) ?? [],
    tags: row.askMeFirst ? ["Approves each collab first"] : [],
    progress: null,
    askMeFirst: !!row.askMeFirst,
    href: row.slug ? `/v/${row.slug}` : null,
  }));
  // Venues with open slots and terms first: there is something to agree on.
  return cards.sort((a, b) => (b.slots.length ? 2 : 0) + (b.terms.length ? 1 : 0) - ((a.slots.length ? 2 : 0) + (a.terms.length ? 1 : 0)));
}

async function communityCards(userId: string): Promise<MatchCard[]> {
  const rows = await db
    .select({ profile: creatorProfiles })
    .from(creatorProfiles)
    .innerJoin(users, eq(users.id, creatorProfiles.userId))
    .where(and(eq(creatorProfiles.completed, true), notTestAccount(), ne(creatorProfiles.userId, userId)))
    .limit(300);
  return rows.map(({ profile }): MatchCard => {
    const card = toCommunityCard(profile as any);
    return {
      key: matchKey("community", profile.userId),
      type: "community",
      id: profile.userId,
      ownerId: profile.userId,
      title: card.name || "Community",
      kicker: ["Community", card.what, card.city].filter(Boolean).join(" · "),
      about: card.looksFor,
      photoUrl: card.photoUrl,
      city: card.city,
      extraCities: profile.extraCities ?? [],
      terms: [],
      slots: [],
      tags: card.tags,
      progress: null,
      askMeFirst: false,
      href: `/communities/${profile.userId}`,
    };
  });
}

async function brandCards(userId: string): Promise<MatchCard[]> {
  const [sponsors, promoters] = await Promise.all([
    db
      .select({ profile: sponsorProfiles })
      .from(sponsorProfiles)
      .innerJoin(users, eq(users.id, sponsorProfiles.userId))
      .where(and(
        eq(sponsorProfiles.completed, true),
        or(isNull(sponsorProfiles.openToContact), eq(sponsorProfiles.openToContact, true)),
        notTestAccount(),
        ne(sponsorProfiles.userId, userId),
      ))
      .limit(300),
    db
      .select({ profile: promoterProfiles })
      .from(promoterProfiles)
      .innerJoin(users, eq(users.id, promoterProfiles.userId))
      .where(and(eq(promoterProfiles.completed, true), eq(promoterProfiles.promoterType, "brand"), notTestAccount(), ne(promoterProfiles.userId, userId)))
      .limit(300),
  ]);
  const byUser = new Map<string, { sponsor: any; promoter: any }>();
  for (const { profile } of sponsors) byUser.set(profile.userId, { sponsor: profile, promoter: null });
  for (const { profile } of promoters) {
    const entry = byUser.get(profile.userId) ?? { sponsor: null, promoter: null };
    entry.promoter = profile;
    byUser.set(profile.userId, entry);
  }
  return Array.from(byUser.entries()).map(([brandId, { sponsor, promoter }]): MatchCard => {
    const words = brandProfileWords(sponsor, promoter);
    const name = sponsor?.displayName || promoter?.displayName || "Brand";
    return {
      key: matchKey("brand", brandId),
      type: "brand",
      id: brandId,
      ownerId: brandId,
      title: name,
      kicker: ["Brand", words.subline].filter(Boolean).join(" · "),
      about: (sponsor?.offerDescription || promoter?.bio || sponsor?.targetAudience || null)?.slice?.(0, 280) ?? null,
      photoUrl: sponsor?.logoUrl || promoter?.profilePhoto || null,
      city: promoter?.city ?? null,
      terms: words.offers.map((row) => [row.label, row.value].filter(Boolean).join(": ")),
      slots: [],
      tags: [...words.chips.map((chip) => chip.label), ...words.lookingFor.slice(0, 2)].slice(0, 4),
      progress: null,
      askMeFirst: false,
      href: `/brands/${brandId}`,
    };
  });
}

async function promoterCards(userId: string): Promise<MatchCard[]> {
  const rows = await db
    .select({ profile: promoterProfiles })
    .from(promoterProfiles)
    .innerJoin(users, eq(users.id, promoterProfiles.userId))
    .where(and(
      eq(promoterProfiles.completed, true),
      or(isNull(promoterProfiles.promoterType), ne(promoterProfiles.promoterType, "brand")),
      notTestAccount(),
      ne(promoterProfiles.userId, userId),
    ))
    .limit(300);
  return rows.map(({ profile }): MatchCard => ({
    key: matchKey("promoter", profile.userId),
    type: "promoter",
    id: profile.userId,
    ownerId: profile.userId,
    title: profile.displayName || "Promoter",
    kicker: ["Promoter", profile.category ? categoryLabel(profile.category, profile.categoryOther) : null, profile.city].filter(Boolean).join(" · "),
    about: profile.bio ? String(profile.bio).slice(0, 280) : null,
    photoUrl: profile.profilePhoto || null,
    city: profile.city ?? null,
    terms: profile.typicalReach ? [`Reach: ${profile.typicalReach}`] : [],
    slots: [],
    tags: profile.openToCommissionDeals !== false ? ["Commission deals"] : [],
    progress: null,
    askMeFirst: false,
    href: null,
  }));
}

async function eventCards(userId: string): Promise<MatchCard[]> {
  // A day of slack, as on the Promote page: whether an event has started or
  // ended is checked per event, in its own city's time, below.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select()
    .from(experiences)
    .where(and(
      inArray(experiences.status, ["approved", "published"]),
      or(isNull(experiences.hiddenFromPublic), eq(experiences.hiddenFromPublic, false)),
      isNull(experiences.archivedAt),
      or(gte(experiences.startDate, since), gte(experiences.endDate, since)),
      ne(experiences.creatorId, userId),
    ))
    .orderBy(asc(experiences.startDate))
    .limit(200);
  return promotableEventCards(rows, async (id) => Number((await storage.getMVGProgress(id)).current_participants) || 0);
}

type EventCardRow = LiveEventCandidate & {
  id: string;
  slug: string | null;
  title: string;
  creatorId: string | null;
  coverImageUrl: string | null;
  city: string | null;
  location?: string | null;
  manualVenueAddress?: string | null;
  shortDescription: string | null;
  promoterEnabled: boolean | null;
};

/**
 * The event cards a promoter sees: only events the Promote page lists too
 * (isLivePromotableEvent). Checking the start day alone kept an event that
 * ended earlier today, or one that is full or no longer on sale.
 */
export async function promotableEventCards(
  rows: EventCardRow[],
  bookedPeople: (eventId: string) => Promise<number>,
  now: Date = new Date(),
): Promise<MatchCard[]> {
  const live = await Promise.all(rows.map(async (row) =>
    row.creatorId && isLivePromotableEvent(row, await bookedPeople(row.id), now) ? row : null));
  const cards = live.filter((row): row is EventCardRow => row !== null).map((row): MatchCard => {
    const day = row.startDate ? new Date(row.startDate).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : null;
    return {
      key: matchKey("event", row.id),
      type: "event",
      id: row.id,
      ownerId: row.creatorId!,
      title: row.title,
      kicker: ["Event", day, row.city].filter(Boolean).join(" · "),
      about: row.shortDescription ? String(row.shortDescription).slice(0, 280) : null,
      photoUrl: row.coverImageUrl || null,
      city: cityOfEvent(row),
      terms: [],
      slots: [],
      tags: row.promoterEnabled ? ["Open to promoters"] : [],
      progress: null,
      askMeFirst: false,
      href: `/e/${row.slug || row.id}`,
    };
  });
  // Events that already ask for promoters first.
  return cards.sort((a, b) => (b.tags.length ? 1 : 0) - (a.tags.length ? 1 : 0));
}

async function collabIdeaCards(userId: string, role: MatchRole): Promise<MatchCard[]> {
  const ideas = (await storage.getOpenCollabIdeas(200)).filter((idea: any) => idea.posterId !== userId && !idea.isStarter);
  if (!ideas.length) return [];
  const invites = await storage.getCollabIdeaInvitesForIdeas(ideas.map((idea) => idea.id));
  const cards: MatchCard[] = [];
  for (const idea of ideas as any[]) {
    const seeking: string[] = idea.seekingPartnerTypes?.length ? idea.seekingPartnerTypes : [idea.seekingPartnerType].filter(Boolean);
    const open = openPartnerTypes(seeking, invites.get(idea.id) ?? [], idea.estimatedStart);
    if (!open.length || !ideaFitsRole(open, role)) continue;
    const looking = open.map((type) => ({ venue: "a venue", sponsor: "a brand", community: "a community", promoter: "a promoter", service_provider: "a provider", organizer: "an organiser" } as Record<string, string>)[type]).filter(Boolean);
    cards.push({
      key: matchKey("collab_idea", idea.id),
      type: "collab_idea",
      id: idea.id,
      ownerId: idea.posterId,
      title: idea.title,
      kicker: ["Collab idea", idea.city].filter(Boolean).join(" · "),
      about: idea.description ? String(idea.description).slice(0, 280) : null,
      photoUrl: idea.photoUrl || null,
      city: idea.city ?? null,
      terms: idea.dealPreference ? [String(idea.dealPreference)] : [],
      slots: [],
      tags: looking.length ? [`Looking for ${looking.join(", ")}`] : [],
      progress: { filled: seeking.length - open.length, total: seeking.length },
      askMeFirst: false,
      href: null,
    });
  }
  return cards;
}

/** Platform starter ideas (admin list, board ST1), one per title, those nobody hosts yet. */
async function starterCards(): Promise<MatchCard[]> {
  const rows = await db
    .select({ id: collabIdeas.id, title: collabIdeas.title, description: collabIdeas.description, photoUrl: collabIdeas.photoUrl, city: collabIdeas.city })
    .from(collabIdeas)
    .where(and(eq(collabIdeas.isStarter, true), eq(collabIdeas.status, "open"), isNull(collabIdeas.hostUserId)))
    .orderBy(asc(collabIdeas.createdAt))
    .limit(200);
  const seen = new Set<string>();
  const cards: MatchCard[] = [];
  for (const row of rows) {
    const title = String(row.title || "").trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    cards.push({
      key: matchKey("starter", row.id),
      type: "starter",
      id: row.id,
      ownerId: null,
      title,
      kicker: "Starter idea",
      about: row.description ?? null,
      photoUrl: row.photoUrl ?? null,
      city: null,
      terms: [],
      slots: [],
      tags: ["Use it as your own collab idea"],
      progress: null,
      askMeFirst: false,
      href: null,
    });
  }
  return cards;
}

const LOADERS: Record<MatchCardType, (userId: string, role: MatchRole) => Promise<MatchCard[]>> = {
  venue: venueCards,
  community: communityCards,
  brand: brandCards,
  promoter: promoterCards,
  event: eventCards,
  collab_idea: collabIdeaCards,
};

/** The city whose stack to show: the one asked for, else the account's, else Barcelona. Never all of them by accident. */
async function stackCity(userId: string, requestedCity: string | null): Promise<string> {
  if (requestedCity) return requestedCity;
  const [account] = await db.select({ city: users.preferredCity }).from(users).where(eq(users.id, userId)).limit(1);
  return account?.city || DEFAULT_CITY;
}

export async function matchCardsFor(userId: string, requestedRole: string | null, requestedCity: string | null = null): Promise<MatchCardsResponse> {
  const role = matchRoleFor(requestedRole, await drizzleMatchStore.rolesOf(userId));
  if (!role) return { role: null, types: [], cards: [], starters: [] };
  const types = matchCardTypesFor(role);
  const [city, decided, ...lists] = await Promise.all([
    stackCity(userId, requestedCity),
    db.select({ cardType: matchDecisions.cardType, cardId: matchDecisions.cardId }).from(matchDecisions).where(eq(matchDecisions.userId, userId)),
    ...types.map((type) => LOADERS[type](userId, role).catch((error) => {
      // One source that fails leaves the others standing.
      console.error(`[match] could not load ${type} cards:`, error?.message || error);
      return [] as MatchCard[];
    })),
  ]);
  const gone = new Set((decided as Array<{ cardType: string; cardId: string }>).map((row) => matchKey(row.cardType, row.cardId)));
  const cards = interleaveCards((lists as MatchCard[][]).flat().filter((card) => cardFitsCity(card, city) && !gone.has(card.key)));
  const starters = cards.length < MATCH_STARTER_FILL
    ? (await starterCards().catch(() => [] as MatchCard[])).filter((card) => !gone.has(card.key))
    : [];
  return { role, types, cards, starters };
}

export function registerMatchRoutes(app: Express, deps: {
  isAuthenticated: any;
  resolveCurrentUserId: (req: any) => string | undefined;
  store?: MatchStore;
  loadCards?: (userId: string, role: string | null, city: string | null) => Promise<MatchCardsResponse>;
}) {
  const store = deps.store ?? drizzleMatchStore;
  const loadCards = deps.loadCards ?? matchCardsFor;
  const fail = (res: any, error: any, fallback: string) => {
    if (error instanceof MatchError) return res.status(error.status).json({ message: error.message });
    console.error(`[match] ${fallback}:`, error);
    return res.status(500).json({ message: fallback });
  };

  app.get("/api/match/cards", deps.isAuthenticated, async (req: any, res) => {
    try {
      const userId = deps.resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      res.set("Cache-Control", "private, no-store");
      const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
      res.json(await loadCards(userId, text(req.query.role), text(req.query.city)));
    } catch (error) {
      fail(res, error, "Could not load Match");
    }
  });

  app.post("/api/match/skip", deps.isAuthenticated, async (req: any, res) => {
    try {
      const userId = deps.resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const type = String(req.body?.type || "");
      const id = String(req.body?.id || "").trim();
      if (!id || !(MATCH_CARD_TYPES as string[]).concat("starter").includes(type)) {
        return res.status(400).json({ message: "Choose a card to skip" });
      }
      await store.recordDecision(userId, type, id.slice(0, 200), "skip");
      res.json({ skipped: true });
    } catch (error) {
      fail(res, error, "Could not skip that card");
    }
  });

  app.post("/api/match", deps.isAuthenticated, async (req: any, res) => {
    try {
      const result = await performMatch({
        userId: deps.resolveCurrentUserId(req),
        role: req.body?.role ?? null,
        type: req.body?.type,
        id: req.body?.id,
      }, store);
      res.status(result.created ? 201 : 200).json(result);
    } catch (error) {
      fail(res, error, "Could not open the deal room");
    }
  });

  app.post("/api/match/rooms/:roomId/answer", deps.isAuthenticated, async (req: any, res) => {
    try {
      res.json(await answerMatchRequest({
        userId: deps.resolveCurrentUserId(req),
        roomId: req.params.roomId,
        accept: req.body?.accept === true,
      }, store));
    } catch (error) {
      fail(res, error, "Could not answer the match request");
    }
  });
}
