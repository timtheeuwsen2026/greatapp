import type { Express } from "express";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { isAuthenticated } from "./supabaseAuth";
import { getPublicAppBaseUrl } from "./publicUrl";
import { collabIdeaInvites, collabIdeas, experiencePartners } from "@shared/schema";
import { sanitiseConcept, type IdeaNeedId, type IdeaSlot } from "@shared/conceptIdea";
import {
  ideaInviteStatusLabel,
  ideaInviteToPartnerEntry,
  ideaReplyStatusLabel,
  needForReply,
  needLabel,
  partnerDealFromIdea,
} from "@shared/ideaHandoff";
import { partnerDealLabel, partnerTermSummary, sanitisePartnerEntry } from "@shared/eventPartners";

/**
 * The idea's partner invites and board replies, for the event builder's
 * Partners step and for Partner Home (Tim, 11 Dec, point 1).
 *
 * The idea writes its invites as Collab invites on its posting. The builder
 * keeps its own partner list, and Partner Home read only real partner rows,
 * so an idea invite showed nowhere after "Make it an event". These routes and
 * helpers join the two up. The mapping itself is in @shared/ideaHandoff.
 */

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

function personName(user: { firstName?: string | null; lastName?: string | null } | null | undefined): string | null {
  return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || null;
}

/** A venue is known by its space's name ("Raro Coffee"), anyone else by their own. */
async function partnerName(userId: string | null | undefined, need: string): Promise<string | null> {
  if (!userId) return null;
  const user = await storage.getUser(userId).catch(() => undefined);
  if (need === "venue") {
    const spaces = await storage.getVenuesByCreator(userId).catch(() => []);
    const space = (spaces as any[])?.[0]?.name;
    if (space) return space;
  }
  return personName(user);
}

/**
 * Is this partner row's token an idea invite's token? Such a partner was
 * already invited by the idea, so publishing must not email them again.
 */
export async function isIdeaInviteToken(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  try {
    const invite = await storage.getCollabIdeaInviteByToken(token);
    return !!invite;
  } catch {
    // Unsure: say yes. A missing second email is better than a duplicate one.
    return true;
  }
}

/**
 * Somebody accepted or declined an idea invite after the idea became an
 * event: the event's partner row made from it follows. Accepting claims the
 * row for their account, so the deal is on their Partner Home to accept; a
 * "no" declines it. Never throws.
 */
export async function followIdeaInviteOnEvent(token: string, userId: string, answer: "accepted" | "declined"): Promise<void> {
  try {
    const row = await storage.getExperiencePartnerByToken(token);
    if (!row || row.status === "confirmed" || row.status === "declined") return;
    if (row.partnerUserId && row.partnerUserId !== userId) return;
    if (answer === "declined") {
      await storage.updateExperiencePartnerStatus(row.id, "declined", { partnerUserId: userId });
    } else if (!row.partnerUserId) {
      await db.update(experiencePartners)
        .set({ partnerUserId: userId, updatedAt: new Date() })
        .where(and(eq(experiencePartners.id, row.id), isNull(experiencePartners.partnerUserId)));
    }
  } catch (error) {
    console.error("Idea invite answered, but the event's partner row did not follow:", error);
  }
}

export type PartnerHomeIdeaInvite = {
  id: string;
  ideaTitle: string;
  posterName: string;
  needLabel: string;
  dealLine: string | null;
  status: string;
  statusLabel: string;
  /** Where to answer: the idea invite, or the event's deal once it is an event. */
  url: string;
  isEvent: boolean;
  waitingOnYou: boolean;
};

/**
 * The idea invites sent to this account, by account or by its email address,
 * for Partner Home. A "no" is left out, and so is one whose event partner row
 * is already this account's (it shows there with the deal).
 */
export async function ideaInvitesForPartnerHome(userId: string): Promise<PartnerHomeIdeaInvite[]> {
  const user = await storage.getUser(userId).catch(() => undefined);
  const email = String(user?.email || "").trim().toLowerCase();
  const rows = await db.select().from(collabIdeaInvites)
    .where(and(
      email
        ? or(eq(collabIdeaInvites.invitedUserId, userId), and(isNull(collabIdeaInvites.invitedUserId), sql`lower(${collabIdeaInvites.email}) = ${email}`))
        : eq(collabIdeaInvites.invitedUserId, userId),
      ne(collabIdeaInvites.status, "declined"),
    ))
    .orderBy(desc(collabIdeaInvites.createdAt))
    .limit(50);
  if (!rows.length) return [];

  const ideaIds = Array.from(new Set(rows.map((row) => row.ideaId)));
  const ideas = await db.select().from(collabIdeas).where(inArray(collabIdeas.id, ideaIds));
  const ideaById = new Map(ideas.map((idea) => [idea.id, idea]));
  const eventRows = await db.select().from(experiencePartners)
    .where(inArray(experiencePartners.inviteToken, rows.map((row) => row.token)));
  const eventRowByToken = new Map(eventRows.map((row) => [row.inviteToken, row]));

  const out: PartnerHomeIdeaInvite[] = [];
  for (const invite of rows) {
    const idea = ideaById.get(invite.ideaId);
    if (!idea || idea.posterId === userId) continue;
    const eventRow = eventRowByToken.get(invite.token);
    if (eventRow && (eventRow.partnerUserId === userId || eventRow.status === "declined")) continue;
    const poster = await storage.getUser(idea.posterId).catch(() => undefined);
    const concept = idea.experienceDraftId
      ? sanitiseConcept((await storage.getExperienceDraftById(idea.experienceDraftId).catch(() => undefined))?.concept)
      : null;
    const deal = partnerDealFromIdea(invite.partnerType, concept?.slots?.[invite.partnerType as IdeaNeedId]);
    const entry = deal ? sanitisePartnerEntry({ ...deal, name: "x" }) : null;
    out.push({
      id: invite.id,
      ideaTitle: idea.title,
      posterName: poster?.firstName || "An organiser",
      needLabel: needLabel(invite.partnerType),
      dealLine: entry ? `${partnerDealLabel(entry.dealType)} · ${partnerTermSummary(entry)}` : null,
      status: invite.status || "link_generated",
      // In the partner's own words, not the organiser's.
      statusLabel: eventRow
        ? "Now an event: see the deal"
        : invite.status === "accepted" ? "You said yes, terms to agree" : "Waiting for your answer",
      url: eventRow ? `/invite/${invite.token}` : `/collab-invite/${invite.token}`,
      isEvent: !!eventRow,
      waitingOnYou: !!eventRow || invite.status !== "accepted",
    });
  }
  return out;
}

export function registerIdeaPartnerRoutes(app: Express) {
  /**
   * The idea's invites and board replies, for the builder's Partners step.
   * Each invite comes with the partner entry it becomes (type and deal mapped
   * from the idea); the builder puts those on its list.
   */
  app.get("/api/experience-drafts/:id/idea-partners", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not signed in" });
      const draft = await storage.getExperienceDraftById(req.params.id);
      if (!draft) return res.status(404).json({ message: "Draft not found" });
      const viewer = await storage.getUser(userId).catch(() => undefined);
      if (draft.creatorId !== userId && viewer?.role !== "admin") {
        return res.status(403).json({ message: "Access denied" });
      }

      const concept = sanitiseConcept((draft as any).concept);
      const empty = { collabIdeaId: null, invites: [], replies: [] };
      if (!concept?.collabIdeaId) return res.json(empty);
      const idea = await storage.getCollabIdea(concept.collabIdeaId);
      if (!idea || idea.posterId !== draft.creatorId) return res.json(empty);

      const baseUrl = getPublicAppBaseUrl(req);
      const slots = concept.slots ?? {};
      const invites = await storage.getCollabIdeaInvites(idea.id);
      const invitedUserIds = new Set(invites.map((invite) => invite.invitedUserId).filter(Boolean));

      const inviteRows = await Promise.all(invites.map(async (invite) => {
        const need = invite.partnerType;
        const slot = slots[need as IdeaNeedId] as IdeaSlot | undefined;
        const name = await partnerName(invite.invitedUserId, need)
          || (slot?.inviteSource === "platform" ? slot?.inviteName : null)
          || invite.email
          || null;
        return {
          id: invite.id,
          need,
          needLabel: needLabel(need),
          name: name || "Invited by link",
          status: invite.status || "link_generated",
          statusLabel: ideaInviteStatusLabel(invite.status),
          inviteUrl: `${baseUrl}/collab-invite/${invite.token}`,
          token: invite.token,
          entry: ideaInviteToPartnerEntry(invite, slot, name),
        };
      }));

      const responses = await storage.getCollabIdeaResponses(idea.id);
      const replyRows = await Promise.all(responses
        // An accepted direct invite is also written as a reply; it is listed once, as the invite.
        .filter((response) => !invitedUserIds.has(response.responderId))
        .map(async (response) => {
          const need = needForReply(response, idea.seekingPartnerTypes ?? []);
          const name = await partnerName(response.responderId, need) || "Someone on Great";
          const deal = partnerDealFromIdea(need, slots[need] as IdeaSlot | undefined);
          return {
            id: response.id,
            need,
            needLabel: needLabel(need),
            name,
            message: response.message,
            status: response.status || "interested",
            statusLabel: ideaReplyStatusLabel(response.status),
            // Somebody who replied on the board is interest, not a deal: the
            // organiser adds them as a partner when they want to.
            entry: deal
              ? sanitisePartnerEntry({
                  id: `idea-reply-${response.id}`.slice(0, 64),
                  ...deal,
                  name,
                  partnerUserId: response.responderId,
                  source: "platform",
                  status: "invited",
                })
              : null,
          };
        }));

      res.json({ collabIdeaId: idea.id, ideaTitle: idea.title, invites: inviteRows, replies: replyRows });
    } catch (error) {
      console.error("Error loading the idea's partners:", error);
      res.status(500).json({ message: "Could not load the partners from your idea" });
    }
  });
}
