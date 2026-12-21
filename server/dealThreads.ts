import type { Express } from "express";
import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import {
  dealRoomMessages,
  dealRoomReads,
  dealRooms,
  experiences,
  userNotices,
  users,
  venueContracts,
  venueOffers,
  venues,
  type DealRoom,
} from "@shared/schema";
import { describeVenueDealTerms } from "@shared/venueDealCard";
import {
  actionLineText,
  dealLabels,
  dealPhase,
  dealRoomHref,
  isActionLine,
  sortDealThreads,
  venueDealStage,
  type DealThread,
  type DealsResponse,
} from "@shared/dealThreads";
import { loadOrganiserProfile, organiserDisplayName } from "./organiserName";

/**
 * The deal room is the thread (Tim, point 91). An offer an organiser sends to
 * a venue on Great (a venue_contracts row) now opens a deal room as well, the
 * same as a venue's bid and a collab idea already did. The offer, the counter
 * offer and the agreement stay where they were (venue_contracts and
 * venue_offers: payments and payouts read them); the room shows them, and
 * every step of the offer is written into the room as a line, so the other
 * side gets a blue dot.
 *
 * Rooms for offers use the subject "open_event" ("a creator approached a
 * space directly"), with the event id as the subject: one room per event and
 * pair, so a new offer for the same event reopens the same room.
 */

const SUBJECT_LABELS: Record<string, string> = {
  venue_offer: "Offer",
  open_event: "Offer",
  collab_idea: "Collab idea",
  flash_deal: "Free date",
  promotion_deal: "Promotion deal",
  match: "Match",
};

/** Name and place only: a venue's prices and payout details stay out of the room. */
function publicVenue(venue: any) {
  return venue ? { id: venue.id, name: venue.name, city: venue.city ?? null, location: venue.location ?? null } : null;
}

function personName(user: any): string {
  return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Partner";
}

type EnsureInput = {
  subjectType: "venue_offer" | "collab_idea" | "open_event" | "flash_deal" | "promotion_deal" | "match";
  subjectId: string;
  initiatorId: string;
  counterpartId: string;
  initiatorRole?: string | null;
  counterpartRole?: string | null;
  title: string;
  experienceId?: string | null;
  venueId?: string | null;
  currentTerms?: Record<string, any>;
  openingMessage?: string | null;
  /** The opening line as an offer line ("sent an offer: …") rather than a chat message. */
  openingIsAction?: boolean;
  /** When the room should look as if it started: the offer's own date for old offers. */
  startedAt?: Date | null;
  /** Mark the room read for both sides: old offers must not all light up as new. */
  quiet?: boolean;
};

function pairFilter(userA: string, userB: string) {
  return or(
    and(eq(dealRooms.initiatorId, userA), eq(dealRooms.counterpartId, userB)),
    and(eq(dealRooms.initiatorId, userB), eq(dealRooms.counterpartId, userA)),
  );
}

async function markRead(roomId: string, userId: string, at: Date = new Date()) {
  await db
    .insert(dealRoomReads)
    .values({ roomId, userId, lastReadAt: at })
    .onConflictDoUpdate({ target: [dealRoomReads.roomId, dealRoomReads.userId], set: { lastReadAt: at } });
}

/** Open the room for this subject and pair, or hand back the one that exists. */
export async function ensureDealRoomRow(input: EnsureInput): Promise<{ room: DealRoom; created: boolean }> {
  if (input.initiatorId === input.counterpartId) throw new Error("A deal room needs two different parties");
  const find = async () => {
    const [existing] = await db
      .select()
      .from(dealRooms)
      .where(and(
        eq(dealRooms.subjectType, input.subjectType as any),
        eq(dealRooms.subjectId, input.subjectId),
        pairFilter(input.initiatorId, input.counterpartId),
      ))
      .limit(1);
    return existing;
  };
  const existing = await find();
  if (existing) return { room: existing, created: false };

  const startedAt = input.startedAt ?? new Date();
  const [room] = await db
    .insert(dealRooms)
    .values({
      subjectType: input.subjectType as any,
      subjectId: input.subjectId,
      experienceId: input.experienceId ?? null,
      venueId: input.venueId ?? null,
      initiatorId: input.initiatorId,
      counterpartId: input.counterpartId,
      initiatorRole: input.initiatorRole ?? null,
      counterpartRole: input.counterpartRole ?? null,
      title: input.title.slice(0, 200),
      currentTerms: (input.currentTerms ?? {}) as any,
      lastMessageAt: startedAt,
      createdAt: startedAt,
    })
    .onConflictDoNothing()
    .returning();
  // Two requests at once: the other one made it.
  if (!room) {
    const again = await find();
    if (again) return { room: again, created: false };
    throw new Error("The deal room could not be opened");
  }

  if (input.openingMessage) {
    await db.insert(dealRoomMessages).values({
      roomId: room.id,
      senderId: input.initiatorId,
      kind: input.openingIsAction ? "system" : "message",
      body: input.openingMessage,
      createdAt: startedAt,
    });
  }
  // Read up to the room's own start, so the dot compares like with like
  // (the offer's date can come from the database clock).
  await markRead(room.id, input.initiatorId, input.quiet ? startedAt : new Date());
  if (input.quiet) await markRead(room.id, input.counterpartId, startedAt);
  return { room, created: true };
}

/**
 * Write one line into a room: a chat message, or an offer line ("sent a
 * counter offer: …"). Moves the room to the top and gives the other side a
 * blue dot; the person who did it has seen it.
 */
export async function postDealRoomLine(roomId: string, line: {
  senderId: string;
  body: string;
  kind?: "message" | "system";
  status?: "open" | "agreed" | "closed";
  currentTerms?: Record<string, any>;
  /** Skip the line when the room's last line already says this (a publish sent twice). */
  unlessSameAsLast?: boolean;
}): Promise<void> {
  const body = line.body.trim();
  if (!body) return;
  if (line.unlessSameAsLast) {
    const [last] = await db
      .select({ body: dealRoomMessages.body, senderId: dealRoomMessages.senderId })
      .from(dealRoomMessages)
      .where(eq(dealRoomMessages.roomId, roomId))
      .orderBy(desc(dealRoomMessages.createdAt))
      .limit(1);
    if (last && last.body === body && last.senderId === line.senderId) return;
  }
  const now = new Date();
  await db.insert(dealRoomMessages).values({
    roomId,
    senderId: line.senderId,
    kind: line.kind ?? "system",
    body,
    createdAt: now,
  });
  await db
    .update(dealRooms)
    .set({
      lastMessageAt: now,
      updatedAt: now,
      ...(line.status ? { status: line.status } : {}),
      ...(line.currentTerms ? { currentTerms: line.currentTerms as any } : {}),
    })
    .where(eq(dealRooms.id, roomId));
  await markRead(roomId, line.senderId, now);
}

/**
 * A bell notice that is only added once for its key. True when it is new, so
 * the caller can also send a push for it (sendPushToMember does nothing when
 * push is not set up).
 */
export async function addNoticeOnce(notice: {
  userId: string;
  noticeKey: string;
  kind: string;
  title: string;
  body?: string | null;
  link?: string | null;
  experienceId?: string | null;
}): Promise<boolean> {
  if (!notice.userId) return false;
  const rows = await db
    .insert(userNotices)
    .values({
      userId: notice.userId,
      noticeKey: notice.noticeKey.slice(0, 200),
      kind: notice.kind,
      title: notice.title.slice(0, 255),
      body: notice.body ?? null,
      link: notice.link ?? null,
      experienceId: notice.experienceId ?? null,
    } as any)
    .onConflictDoNothing({ target: userNotices.noticeKey })
    .returning({ id: userNotices.id });
  return rows.length > 0;
}

/** Notice plus push, once per key. Never throws: the deal itself is already saved. */
export async function tellAboutDeal(notice: Parameters<typeof addNoticeOnce>[0]): Promise<void> {
  try {
    const fresh = await addNoticeOnce(notice);
    if (!fresh) return;
    const { sendPushToMember } = await import("./pushRoutes");
    await sendPushToMember(notice.userId, {
      title: notice.title.slice(0, 65),
      body: String(notice.body ?? "").split("\n")[0].slice(0, 240) || notice.title,
      link: notice.link ?? undefined,
    });
  } catch (error: any) {
    console.error("[deals] notice failed:", error?.message || error);
  }
}

/**
 * The room for a venue deal on this event: the venue's bid room when there is
 * one, else the room for the organiser's offer, opened now if needed.
 */
export async function ensureVenueDealRoom(experienceId: string, opts: { quiet?: boolean } = {}): Promise<{
  room: DealRoom;
  created: boolean;
  organiserId: string;
  venueOwnerId: string;
} | null> {
  const event: any = await storage.getExperience(experienceId);
  if (!event?.creatorId) return null;
  const contract: any = await storage.getVenueContractByExperience(experienceId);
  const venueId = contract?.venueId || event.linkedVenueId;
  if (!venueId) return null;
  const venue: any = await storage.getVenue(venueId);
  const venueOwnerId = venue?.createdBy;
  const organiserId = event.creatorId;
  if (!venueOwnerId || venueOwnerId === organiserId) return null;

  const rooms = await db
    .select()
    .from(dealRooms)
    .where(and(eq(dealRooms.experienceId, experienceId), pairFilter(organiserId, venueOwnerId)))
    .orderBy(asc(dealRooms.createdAt));
  const existing = rooms.find((room) => room.subjectType === "open_event") || rooms[0];
  if (existing) return { room: existing, created: false, organiserId, venueOwnerId };

  const terms = contract ? describeVenueDealTerms(contract.model, contract.terms || {}) : "";
  const { room, created } = await ensureDealRoomRow({
    subjectType: "open_event",
    subjectId: experienceId,
    initiatorId: organiserId,
    counterpartId: venueOwnerId,
    initiatorRole: "creator",
    counterpartRole: "venue_provider",
    title: event.title || "Event",
    experienceId,
    venueId,
    currentTerms: contract ? { model: contract.model, note: terms } : {},
    openingMessage: contract ? `sent an offer${terms ? `: ${terms}` : ""}.` : null,
    openingIsAction: true,
    // Never later than now: a date written by the database clock can read
    // as hours ahead when the database does not run on UTC.
    startedAt: opts.quiet ? new Date(Math.min(new Date(contract?.createdAt || event.createdAt || Date.now()).getTime() || Date.now(), Date.now())) : null,
    quiet: opts.quiet,
  });
  return { room, created, organiserId, venueOwnerId };
}

/** The room a venue's bid opened, else the event's venue deal room. */
export async function roomForVenueOffer(offer: { id: string; experienceId: string }): Promise<DealRoom | null> {
  const [bidRoom] = await db
    .select()
    .from(dealRooms)
    .where(and(eq(dealRooms.subjectType, "venue_offer" as any), eq(dealRooms.subjectId, offer.id)))
    .limit(1);
  if (bidRoom) return bidRoom;
  return (await ensureVenueDealRoom(offer.experienceId))?.room ?? null;
}

/**
 * Old offers get their room the first time the Deals page loads, quietly
 * (no blue dot, the offer's own date). Best effort: a failure here must not
 * take the page down.
 */
async function openRoomsForOldOffers(userId: string, roomKeys: Set<string>): Promise<number> {
  let opened = 0;
  const myVenues = await db.select({ id: venues.id }).from(venues).where(eq(venues.createdBy, userId));
  const venueIds = myVenues.map((venue) => venue.id);
  const contracts = await db
    .select({ experienceId: venueContracts.experienceId, venueId: venueContracts.venueId, status: venueContracts.status })
    .from(venueContracts)
    .innerJoin(experiences, eq(venueContracts.experienceId, experiences.id))
    .innerJoin(venues, eq(venues.id, venueContracts.venueId))
    .where(and(
      // An organiser booking its own venue has nobody to negotiate with.
      ne(venues.createdBy, venueContracts.creatorId),
      venueIds.length
        ? or(eq(venueContracts.creatorId, userId), inArray(venueContracts.venueId, venueIds))
        : eq(venueContracts.creatorId, userId),
      inArray(venueContracts.status, ["pending", "countered", "accepted"]),
      eq(experiences.linkedVenueId, venueContracts.venueId),
    ))
    .limit(200);
  for (const contract of contracts) {
    if (roomKeys.has(contract.experienceId)) continue;
    roomKeys.add(contract.experienceId);
    const result = await ensureVenueDealRoom(contract.experienceId, { quiet: true }).catch((error) => {
      console.error("[deals] could not open a room for an old offer:", error?.message || error);
      return null;
    });
    if (result?.created) opened += 1;
  }
  return opened;
}

async function loadThreads(userId: string): Promise<DealThread[]> {
  const myRooms = () => db
    .select()
    .from(dealRooms)
    .where(or(eq(dealRooms.initiatorId, userId), eq(dealRooms.counterpartId, userId)))
    .orderBy(desc(dealRooms.lastMessageAt));

  let rooms = await myRooms();
  try {
    const keys = new Set(rooms.map((room) => room.experienceId).filter(Boolean) as string[]);
    if (await openRoomsForOldOffers(userId, keys)) rooms = await myRooms();
  } catch (error: any) {
    console.error("[deals] opening rooms for old offers failed:", error?.message || error);
  }

  const roomIds = rooms.map((room) => room.id);
  const otherIds = Array.from(new Set(rooms.map((room) => (room.initiatorId === userId ? room.counterpartId : room.initiatorId))));
  const eventIds = Array.from(new Set(rooms.map((room) => room.experienceId).filter(Boolean) as string[]));

  const [reads, people, events, contracts, offers, lastLines, openProposals] = await Promise.all([
    roomIds.length
      ? db.select().from(dealRoomReads).where(and(eq(dealRoomReads.userId, userId), inArray(dealRoomReads.roomId, roomIds)))
      : Promise.resolve([] as any[]),
    otherIds.length ? db.select().from(users).where(inArray(users.id, otherIds)) : Promise.resolve([] as any[]),
    eventIds.length
      ? db.select({
          id: experiences.id,
          title: experiences.title,
          status: experiences.status,
          startDate: experiences.startDate,
          endDate: experiences.endDate,
          creatorId: experiences.creatorId,
        }).from(experiences).where(inArray(experiences.id, eventIds))
      : Promise.resolve([] as any[]),
    eventIds.length
      ? db.select({
          experienceId: venueContracts.experienceId,
          status: venueContracts.status,
          createdAt: venueContracts.createdAt,
          venueName: venues.name,
          venueOwnerId: venues.createdBy,
        })
          .from(venueContracts)
          .leftJoin(venues, eq(venues.id, venueContracts.venueId))
          .where(inArray(venueContracts.experienceId, eventIds))
          .orderBy(desc(venueContracts.createdAt))
      : Promise.resolve([] as any[]),
    eventIds.length
      ? db.select({
          experienceId: venueOffers.experienceId,
          status: venueOffers.status,
          venueOwnerId: venueOffers.venueOwnerId,
          venueName: venues.name,
        })
          .from(venueOffers)
          .leftJoin(venues, eq(venues.id, venueOffers.venueId))
          .where(inArray(venueOffers.experienceId, eventIds))
      : Promise.resolve([] as any[]),
    roomIds.length
      ? db.selectDistinctOn([dealRoomMessages.roomId], {
          roomId: dealRoomMessages.roomId,
          senderId: dealRoomMessages.senderId,
          kind: dealRoomMessages.kind,
          body: dealRoomMessages.body,
          createdAt: dealRoomMessages.createdAt,
        })
          .from(dealRoomMessages)
          .where(inArray(dealRoomMessages.roomId, roomIds))
          .orderBy(dealRoomMessages.roomId, desc(dealRoomMessages.createdAt))
      : Promise.resolve([] as any[]),
    roomIds.length
      ? db.select({ roomId: dealRoomMessages.roomId, senderId: dealRoomMessages.senderId })
          .from(dealRoomMessages)
          .where(and(inArray(dealRoomMessages.roomId, roomIds), eq(dealRoomMessages.proposalStatus, "open")))
      : Promise.resolve([] as any[]),
  ]);

  const readAt = new Map(reads.map((read: any) => [read.roomId, read.lastReadAt]));
  const person = new Map(people.map((entry: any) => [entry.id, entry]));
  const eventById = new Map(events.map((event: any) => [event.id, event]));
  const lastLine = new Map(lastLines.map((line: any) => [line.roomId, line]));
  const proposalBy = new Map(openProposals.map((row: any) => [row.roomId, row.senderId]));

  // The organiser's name a venue reads: community name and person.
  const organiserNames = new Map<string, string>();
  for (const room of rooms) {
    const event: any = room.experienceId ? eventById.get(room.experienceId) : null;
    if (!event?.creatorId || event.creatorId === userId || organiserNames.has(event.creatorId)) continue;
    const profile = await loadOrganiserProfile(storage, event.creatorId);
    organiserNames.set(event.creatorId, organiserDisplayName(person.get(event.creatorId), profile));
  }

  const now = new Date();
  return rooms.map((room): DealThread => {
    const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
    const other: any = person.get(otherId);
    const event: any = room.experienceId ? eventById.get(room.experienceId) : null;
    let counterpartName = personName(other);
    let counterpartRole: string | null = (room.initiatorId === userId ? room.counterpartRole : room.initiatorRole) ?? null;
    let subjectLabel = SUBJECT_LABELS[room.subjectType] || "Deal";
    let waitingOn: DealThread["waitingOn"] = null;
    let stage: ReturnType<typeof venueDealStage> = null;

    // A venue deal: the organiser of the event and the owner of the venue.
    const isOrganiser = !!event && event.creatorId === userId;
    const venueSideId = event ? (isOrganiser ? otherId : userId) : null;
    if (event && (event.creatorId === userId || event.creatorId === otherId)) {
      const contract = contracts.find((row: any) => row.experienceId === event.id && row.venueOwnerId === venueSideId);
      const pairOffers = offers.filter((row: any) => row.experienceId === event.id && row.venueOwnerId === venueSideId);
      stage = venueDealStage({ contractStatus: contract?.status, offerStatuses: pairOffers.map((row: any) => row.status) });
      if (stage) {
        const mySide = isOrganiser ? "organiser" : "venue";
        waitingOn = stage.waitingOn ? (stage.waitingOn === mySide ? "me" : "them") : null;
        counterpartRole = isOrganiser ? "venue_provider" : "creator";
        const venueName = contract?.venueName || pairOffers[0]?.venueName;
        counterpartName = isOrganiser ? (venueName || counterpartName) : (organiserNames.get(event.creatorId) || counterpartName);
      }
    }
    if (!stage) {
      const proposer = proposalBy.get(room.id);
      if (proposer) waitingOn = proposer === userId ? "them" : "me";
    }
    // A match on a venue with "Ask me first": the venue has to say yes.
    if (room.matchStatus === "requested" && room.status !== "closed") {
      waitingOn = room.counterpartId === userId ? "me" : "them";
      subjectLabel = "Match request";
    }

    const phase = dealPhase({
      stage: stage?.stage ?? null,
      roomStatus: room.status,
      eventStatus: event?.status,
      eventStart: event?.startDate,
      eventEnd: event?.endDate,
      now,
    });
    if (stage && (phase === "agreed" || phase === "live")) subjectLabel = "Agreement";
    const { label, barLabel } = dealLabels({ phase, waitingOn, otherRole: counterpartRole, declined: stage?.stage === "declined" });

    const line: any = lastLine.get(room.id);
    const seenAt: any = readAt.get(room.id);
    const lastAt = room.lastMessageAt ? new Date(room.lastMessageAt) : null;
    const hasUnread = !!lastAt && (!line || line.senderId !== userId) && (!seenAt || lastAt > new Date(seenAt));
    let preview: string | null = null;
    if (line?.body) {
      const mine = line.senderId === userId;
      if (line.kind === "system" && isActionLine(line.body) && line.senderId) {
        preview = actionLineText(line.body, mine ? "You" : counterpartName);
      } else if (line.kind === "proposal") {
        preview = `${mine ? "You" : counterpartName} proposed new terms.`;
      } else {
        preview = mine && line.kind === "message" ? `You: ${line.body}` : line.body;
      }
    }

    return {
      id: room.id,
      href: dealRoomHref(room.id),
      kind: "room",
      title: event?.title || room.title,
      counterpartName,
      counterpartRole,
      subjectLabel,
      phase,
      label,
      barLabel,
      waitingOn,
      hasUnread,
      needsYou: phase !== "ended" && (hasUnread || waitingOn === "me"),
      preview,
      lastActivityAt: lastAt ? lastAt.toISOString() : null,
      eventDate: event?.startDate ? new Date(event.startDate).toISOString() : null,
      experienceId: room.experienceId ?? null,
    };
  });
}

/** Email invites to venues that are not on Great yet: no room, they wait on the venue. */
async function inviteThreads(userId: string): Promise<DealThread[]> {
  const invites = await storage.getPendingVenueInvitesForCreator(userId).catch(() => [] as any[]);
  return invites.map((invite: any): DealThread => {
    const terms = invite.proposedModel
      ? describeVenueDealTerms(invite.proposedModel, { ...(invite.proposedTerms || {}), value: invite.proposedValue })
      : "";
    return {
      id: `invite:${invite.id}`,
      href: `/deals/invite/${invite.id}`,
      kind: "invite",
      title: invite.experienceTitle || "Event",
      counterpartName: invite.venueName || invite.email || "Venue",
      counterpartRole: "venue_provider",
      subjectLabel: "Invite by email",
      phase: "negotiating",
      label: "Awaiting venue",
      barLabel: "Awaiting venue",
      waitingOn: "them",
      hasUnread: false,
      needsYou: false,
      preview: `You invited them by email${terms ? `: ${terms}` : ""}.`,
      lastActivityAt: invite.lastSentAt ? new Date(invite.lastSentAt).toISOString() : null,
      eventDate: invite.startDate ? new Date(invite.startDate).toISOString() : null,
      experienceId: invite.experienceId ?? null,
    };
  });
}

export async function dealsFor(userId: string): Promise<DealsResponse> {
  const [rooms, invites] = await Promise.all([loadThreads(userId), inviteThreads(userId)]);
  const threads = sortDealThreads([...rooms, ...invites]);
  return { threads, needsYou: threads.filter((thread) => thread.needsYou).length };
}

/**
 * The offer inside a room, for the offer screen at its top: the organiser's
 * offer as the venue reads it (with Accept, Counter offer and Reject), the
 * venue's bid or counter offer as the organiser reads it (Accept, Decline),
 * or the agreed terms.
 */
async function offerForRoom(room: DealRoom, userId: string) {
  if (!room.experienceId) return null;
  const event: any = await storage.getExperience(room.experienceId);
  if (!event?.creatorId) return null;
  const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
  if (event.creatorId !== userId && event.creatorId !== otherId) return null;
  const viewer: "organiser" | "venue" = event.creatorId === userId ? "organiser" : "venue";
  const venueSideId = viewer === "organiser" ? otherId : userId;

  const contract: any = await storage.getVenueContractByExperience(event.id);
  const contractVenue: any = contract?.venueId ? await storage.getVenue(contract.venueId) : null;
  const ownContract = contract && contractVenue?.createdBy === venueSideId ? contract : null;
  const offerRows = (await storage.getVenueOffersForExperience(event.id))
    .filter((row: any) => (row.offer ?? row).venueOwnerId === venueSideId);
  const stage = venueDealStage({
    contractStatus: ownContract?.status,
    offerStatuses: offerRows.map((row: any) => (row.offer ?? row).status),
  });
  if (!stage) return null;

  const pendingRow = offerRows.find((row: any) => ["pending", "admin_review"].includes(String((row.offer ?? row).status)));
  const acceptedRow = offerRows.find((row: any) => String((row.offer ?? row).status) === "accepted");
  const { describeDealForCards } = await import("./venueNotices");
  const extras = await describeDealForCards(event, ownContract);
  const venue = contractVenue || pendingRow?.venue || acceptedRow?.venue || null;

  return {
    viewer,
    stage: stage.stage,
    waitingOn: stage.waitingOn,
    experienceId: event.id,
    // The shape the venue's offer card has always read (/api/venue/pending-offers).
    card: {
      ...event,
      venue: publicVenue(venue),
      contract: ownContract,
      ...extras,
    },
    pendingOffer: pendingRow ? { offer: pendingRow.offer ?? pendingRow, venue: publicVenue(pendingRow.venue), experience: event } : null,
    acceptedOffer: acceptedRow ? { offer: acceptedRow.offer ?? acceptedRow, venue: publicVenue(acceptedRow.venue), experience: event } : null,
    agreementUrl: ownContract ? `/deals/venue/${event.id}` : null,
  };
}

export function registerDealThreadRoutes(app: Express, deps: {
  isAuthenticated: any;
  resolveCurrentUserId: (req: any) => string | undefined;
}) {
  app.get("/api/deals", deps.isAuthenticated, async (req: any, res) => {
    try {
      const userId = deps.resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      res.set("Cache-Control", "private, no-store");
      res.json(await dealsFor(userId));
    } catch (error) {
      console.error("Error loading deals:", error);
      res.status(500).json({ message: "Could not load your deals" });
    }
  });

  app.get("/api/deals/:roomId/offer", deps.isAuthenticated, async (req: any, res) => {
    try {
      const userId = deps.resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [room] = await db.select().from(dealRooms).where(eq(dealRooms.id, req.params.roomId)).limit(1);
      if (!room) return res.status(404).json({ message: "Deal room not found" });
      if (room.initiatorId !== userId && room.counterpartId !== userId) {
        return res.status(403).json({ message: "This deal room is not yours" });
      }
      res.set("Cache-Control", "private, no-store");
      res.json({ offer: await offerForRoom(room, userId) });
    } catch (error) {
      console.error("Error loading the offer of a deal room:", error);
      res.status(500).json({ message: "Could not load the offer" });
    }
  });
}

/**
 * One bell notice per room until the person opens it again, so a chat of ten
 * messages is one notice, not ten. A notice about the room that is still
 * unread (the "New offer: …" that opened it, say) already leads there, so a
 * message adds no second one.
 */
export async function noticeNewDealRoomMessage(room: DealRoom, senderId: string, kind: "message" | "proposal") {
  const recipientId = room.initiatorId === senderId ? room.counterpartId : room.initiatorId;
  const [unread] = await db
    .select({ id: userNotices.id })
    .from(userNotices)
    .where(and(
      eq(userNotices.userId, recipientId),
      eq(userNotices.link, dealRoomHref(room.id)),
      isNull(userNotices.readAt),
    ))
    .limit(1);
  if (unread) return;
  const [read] = await db
    .select({ lastReadAt: dealRoomReads.lastReadAt })
    .from(dealRoomReads)
    .where(and(eq(dealRoomReads.roomId, room.id), eq(dealRoomReads.userId, recipientId)))
    .limit(1);
  const sender = await storage.getUser(senderId);
  const name = personName(sender);
  await tellAboutDeal({
    userId: recipientId,
    noticeKey: `deal-room:${room.id}:${read?.lastReadAt ? new Date(read.lastReadAt).getTime() : "new"}`,
    kind: kind === "proposal" ? "deal_terms" : "deal_message",
    title: kind === "proposal" ? `New terms from ${name}` : `New message from ${name}`,
    body: room.title,
    link: dealRoomHref(room.id),
    experienceId: room.experienceId ?? null,
  });
}
