/**
 * From idea to event without asking twice (Tim, 11 Dec, point 1: "One builder").
 *
 * The idea builder is the front door and the event builder the engine under
 * it. Most idea answers are written straight into the draft's own columns
 * (`buildIdeaDraftFields`). Two things need more than that, and live here:
 *
 *  1. `carryIdeaIntoBuilder`: ideas saved before those columns were written
 *     (the minimum group, the one line as the card's short description, a
 *     place that is not a Great venue). Copied once, when the builder opens
 *     the draft, and only into fields still on their default, so nothing the
 *     organiser changed in the builder is ever overwritten.
 *
 *  2. The idea's partner invites. The idea writes them as Collab invites on its
 *     posting; the builder's Partners step keeps its own list. These helpers
 *     turn each invite into a partner entry on that list, with the partner
 *     type and deal mapped from the idea's answers and the invite's own token,
 *     so publishing makes a real partner of it without a second email.
 */

import {
  IDEA_LINE_MAX,
  IDEA_NEEDS,
  describePeopleEarn,
  ideaMinimumGroupFields,
  isConceptDraft,
  parseAmountPerPerson,
  parseCommissionPct,
  parseServiceFee,
  sanitiseConcept,
  type IdeaNeedId,
  type IdeaSlot,
} from "./conceptIdea";
import {
  sanitisePartnerEntry,
  type EventPartnerEntry,
  type PartnerDealTypeId,
  type PartnerTerms,
  type PartnerTypeId,
} from "./eventPartners";

/** The builder's default minimum group: a draft still on it was never set. */
const BUILDER_DEFAULT_MINIMUM = 6;

/**
 * The fields to copy from the idea when the builder opens a draft, or null
 * when there is nothing to do (not an idea, or already carried once).
 * Always marks the concept as carried, so this runs once per draft.
 */
export function carryIdeaIntoBuilder(draft: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!draft || !isConceptDraft(draft)) return null;
  const concept = sanitiseConcept(draft.concept);
  if (!concept || concept.handoff?.carried) return null;

  const patch: Record<string, any> = {};

  // The minimum group: the builder showed its own 6, whatever the idea said.
  const minimum = ideaMinimumGroupFields(concept.groupSizeMin);
  const stored = draft.mvgMinimumSize ?? null;
  if (minimum && (stored === null || Number(stored) === BUILDER_DEFAULT_MINIMUM)) {
    Object.assign(patch, minimum);
  }

  // The one line is the card's short description.
  const line = String(draft.description ?? "").trim();
  if (!String(draft.shortDescription ?? "").trim() && line && line.length <= IDEA_LINE_MAX) {
    patch.shortDescription = line;
  }

  // A place that is not a Great venue: the builder's Manual Address, with the
  // place, its city and pin the idea already saved.
  const venueType = draft.venueType || "catalog";
  if (venueType === "catalog" && !String(draft.selectedVenueId ?? "").trim()
    && !concept.linkedVenueId && String(draft.location ?? "").trim()) {
    patch.venueType = "outdoor";
  }

  patch.concept = { ...concept, handoff: { ...(concept.handoff ?? {}), carried: true } };
  return patch;
}

// ── The idea's partner invites ─────────────────────────────────────────────

/** A Collab invite as the idea wrote it (`collab_idea_invites`). */
export type IdeaInviteLike = {
  id: string;
  partnerType: string;
  token: string;
  email?: string | null;
  invitedUserId?: string | null;
  status?: string | null;
};

/** The idea's need, as the builder's partner type. A venue is not a partner row. */
export function partnerTypeForNeed(need: unknown): PartnerTypeId | null {
  switch (need) {
    case "community": return "community";
    case "sponsor": return "sponsor_brand";
    case "service_provider": return "service_provider";
    case "promoter": return "affiliate";
    default: return null;
  }
}

export function needLabel(need: unknown): string {
  return IDEA_NEEDS.find((entry) => entry.id === need)?.label ?? "A partner";
}

/**
 * The idea's answers for one need, as a builder deal. Where the idea's
 * answer has no exact builder deal it takes the closest one and says so in
 * the notes, for the organiser to settle with the partner:
 *  - "€ per person who checks in" becomes "Bring people, get a reward" with
 *    the amount as the reward, 1 per person;
 *  - a service provider's fee becomes a Content License with a flat fee.
 */
export function partnerDealFromIdea(need: unknown, slot: Partial<IdeaSlot> | null | undefined):
  { partnerType: PartnerTypeId; dealType: PartnerDealTypeId; terms: PartnerTerms } | null {
  const partnerType = partnerTypeForNeed(need);
  if (!partnerType) return null;
  const value = slot ?? {};

  if (need === "promoter") {
    return {
      partnerType,
      dealType: "commission_per_ticket",
      terms: { commissionPct: parseCommissionPct(value.commissionPct) ?? 10, showInExperiencePool: false },
    };
  }

  if (need === "community") {
    switch (value.earn) {
      case "commission_per_ticket":
        return {
          partnerType,
          dealType: "commission_per_ticket",
          terms: { commissionPct: parseCommissionPct(value.commissionPct) ?? 0, showInExperiencePool: false },
        };
      case "member_discount":
        return { partnerType, dealType: "member_discount", terms: { notes: "From your idea: a discount for their members. Agree how much." } };
      case "per_person": {
        const amount = parseAmountPerPerson(value.amountPerPerson);
        return {
          partnerType,
          dealType: "milestone_barter",
          terms: {
            milestoneAttendeeTarget: 1,
            milestoneRewardTickets: 1,
            milestoneRewardDescription: amount ? `€${amount.toFixed(2)}` : "An amount per person",
            notes: `From your idea: ${describePeopleEarn(value as IdeaSlot) ?? "an amount per person who checks in"}. Great does not pay this out yet: settle it with them.`,
          },
        };
      }
      default:
        return { partnerType, dealType: "milestone_barter", terms: {} };
    }
  }

  if (need === "sponsor") {
    const parts = [
      value.need ? `They give: ${value.need}` : null,
      value.giveBack ? `You give back: ${value.giveBack}` : null,
    ].filter(Boolean);
    return { partnerType, dealType: "brand_barter", terms: { productDescription: parts.join(". ") || undefined } };
  }

  // Service provider.
  const service = typeof value.service === "string" && value.service.trim() ? value.service.trim() : null;
  if (value.servicePay === "content_license") {
    return { partnerType, dealType: "content_license", terms: { notes: service ? `From your idea: ${service}` : undefined } };
  }
  if (value.servicePay === "fee") {
    const fee = parseServiceFee(value.feeAmount);
    return {
      partnerType,
      dealType: "content_license",
      terms: {
        licenseSubtype: "flat_fee",
        ...(fee ? { amount: fee, currency: "eur" } : {}),
        notes: `From your idea: a fee for the job${service ? ` (${service})` : ""}${fee ? "" : ". Agree the amount"}.`,
      },
    };
  }
  return { partnerType, dealType: "brand_barter", terms: { productDescription: service ?? undefined } };
}

/** The builder status of an idea invite: only a "no" is an answer to the event's deal. */
export function partnerStatusForInvite(status: unknown): "invited" | "declined" {
  return status === "declined" ? "declined" : "invited";
}

/** "Opened the invite", "Said no" … for the Partners step and Partner Home. */
export function ideaInviteStatusLabel(status: unknown): string {
  switch (status) {
    case "email_sent": return "Invite sent";
    case "opened": return "Opened the invite";
    case "accepted": return "Said yes, terms to agree";
    case "declined": return "Said no";
    case "link_generated":
    default:
      return "Link made, not opened yet";
  }
}

/** A board reply's status in words. */
export function ideaReplyStatusLabel(status: unknown): string {
  switch (status) {
    case "accepted": return "You took it forward";
    case "withdrawn": return "Withdrew";
    default: return "Replied on the board";
  }
}

/** The stable id of the partner entry made from one idea invite. */
export function ideaInviteEntryId(inviteId: string): string {
  return `idea-${inviteId}`.slice(0, 64);
}

/**
 * One idea invite as a partner entry on the builder's list. The invite's own
 * token becomes the entry's invite token, which is how publishing knows the
 * partner was already invited (no second email) and how the invite link
 * finds the event's deal later. Null for a venue invite.
 */
export function ideaInviteToPartnerEntry(
  invite: IdeaInviteLike,
  slot: Partial<IdeaSlot> | null | undefined,
  name: string | null | undefined,
): EventPartnerEntry | null {
  const deal = partnerDealFromIdea(invite.partnerType, slot);
  if (!deal || !invite.token) return null;
  return sanitisePartnerEntry({
    id: ideaInviteEntryId(invite.id),
    partnerType: deal.partnerType,
    name: (name ?? "").trim() || invite.email || "Invited by link",
    partnerUserId: invite.invitedUserId ?? null,
    email: invite.email ?? null,
    source: invite.invitedUserId ? "platform" : "invite_link",
    dealType: deal.dealType,
    terms: deal.terms,
    status: partnerStatusForInvite(invite.status),
    inviteToken: invite.token,
  });
}

/**
 * Put the idea's invites on the builder's partner list.
 *
 *  - An invite already on the list keeps every change the organiser made; it
 *    only follows the partner's own answer (a "no") and picks up the account
 *    of somebody who claimed a link.
 *  - An invite the organiser removed from the list stays removed.
 *  - A "no" is never added.
 *
 * `changed` is false when the list is exactly as it was.
 */
export function mergeIdeaInviteEntries(
  current: EventPartnerEntry[],
  fromIdea: EventPartnerEntry[],
  handledTokens: string[] = [],
): { entries: EventPartnerEntry[]; handledTokens: string[]; changed: boolean } {
  const entries = [...(Array.isArray(current) ? current : [])];
  const handled = new Set(handledTokens);
  let changed = false;

  for (const idea of fromIdea) {
    if (!idea?.inviteToken) continue;
    const index = entries.findIndex((entry) => entry.inviteToken === idea.inviteToken || entry.id === idea.id);
    if (index >= 0) {
      const entry = entries[index];
      const next = { ...entry };
      if (idea.status === "declined" && entry.status !== "declined") next.status = "declined";
      if (!entry.partnerUserId && idea.partnerUserId) next.partnerUserId = idea.partnerUserId;
      if (next.status !== entry.status || next.partnerUserId !== entry.partnerUserId) {
        entries[index] = next;
        changed = true;
      }
      if (!handled.has(idea.inviteToken)) {
        handled.add(idea.inviteToken);
        changed = true;
      }
      continue;
    }
    if (handled.has(idea.inviteToken)) continue;
    handled.add(idea.inviteToken);
    changed = true;
    if (idea.status === "declined") continue;
    entries.push(idea);
  }

  return { entries, handledTokens: Array.from(handled), changed };
}

/**
 * Which kind of partner a board reply is, from what the replier is on Great.
 * Falls back to the one partner the idea looks for, else a community.
 */
export function needForReply(
  reply: { responderRole?: string | null; venueId?: string | null },
  seeking: unknown[],
): IdeaNeedId {
  if (reply.venueId || reply.responderRole === "venue_provider") return "venue";
  if (reply.responderRole === "service_provider") return "service_provider";
  if (reply.responderRole === "promoter") return "promoter";
  const partners = (Array.isArray(seeking) ? seeking : [])
    .filter((need): need is IdeaNeedId => need === "community" || need === "sponsor" || need === "service_provider" || need === "promoter");
  return partners.length === 1 ? partners[0] : "community";
}
