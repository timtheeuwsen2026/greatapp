import type { Express, RequestHandler } from "express";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  communityGroupMessages,
  communityGroups,
  contentReports,
  dealRoomMessages,
  dealRooms,
  experienceMessages,
  experiences,
  participantProfiles,
  userBlocks,
  users,
  type ContentReport,
} from "@shared/schema";
import {
  REPORT_REASON_LABELS,
  REPORT_STATUSES,
  blockPayloadSchema,
  reportPayloadSchema,
  type ReportContextType,
  type ReportReason,
  type ReportStatus,
  type ReportTargetType,
} from "@shared/reportOptions";
import { db } from "./db";
import { storage } from "./storage";
import { notificationService } from "./notifications";
import { getConfiguredPublicAppBaseUrl } from "./publicUrl";
import { isAuthenticated as requireSignIn } from "./supabaseAuth";

/**
 * Report and block (App Store guideline 1.2).
 *
 * Members report a message or a profile and block other members. A report
 * names only the target: who wrote it, where, and what it said are copied from
 * the stored row, so nobody can file a report against a member for words they
 * never posted. Admins list, dismiss and remove; every new report is emailed
 * to the team so it is handled within 24 hours.
 */

const SNAPSHOT_LIMIT = 5000;

type Person = { id: string; firstName: string | null; lastName: string | null; email: string | null; suspendedAt?: Date | null };

export type ResolvedReportTarget = {
  reportedUserId: string;
  contextType: ReportContextType | null;
  contextId: string | null;
  contentSnapshot: string;
};

export type ReportTargetResolution =
  | { ok: true; target: ResolvedReportTarget }
  | { ok: false; status: 400 | 404; message: string };

/** Reads the rows a report can point at. The database version is below; tests pass their own. */
export interface ReportTargetLookup {
  eventMessage(id: string): Promise<
    | { userId: string; experienceId: string; message: string; isPrivate: boolean | null; recipientId: string | null }
    | undefined
  >;
  groupMessage(id: string): Promise<{ userId: string; groupId: string; content: string } | undefined>;
  dealRoomMessage(id: string): Promise<
    | {
        senderId: string | null;
        roomId: string;
        kind: string | null;
        body: string | null;
        proposal: unknown;
        initiatorId: string;
        counterpartId: string;
      }
    | undefined
  >;
  profile(userId: string): Promise<
    | {
        id: string;
        firstName: string | null;
        lastName: string | null;
        displayName?: string | null;
        location?: string | null;
        occupation?: string | null;
        bio?: string | null;
      }
    | undefined
  >;
}

export type AdminReportRow = {
  report: ContentReport;
  reporter: Person | null;
  reportedUser: Person | null;
  contextTitle: string | null;
};

export type BlockedMemberRow = {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  blockedAt: Date | null;
};

export interface ReportStore extends ReportTargetLookup {
  /** Returns the reporter's open report on this target when there is one, else inserts. */
  createReportOnce(values: {
    reporterId: string;
    reportedUserId: string;
    targetType: ReportTargetType;
    targetId: string;
    contextType: ReportContextType | null;
    contextId: string | null;
    contentSnapshot: string;
    reason: ReportReason;
    details: string | null;
  }): Promise<{ report: ContentReport; created: boolean }>;
  listReports(status?: ReportStatus): Promise<AdminReportRow[]>;
  getReport(id: string): Promise<ContentReport | undefined>;
  dismissReport(id: string, handledBy: string | null): Promise<ContentReport | undefined>;
  /** Deletes the reported message (not a profile) and closes every open report on it. */
  removeReportedContent(report: ContentReport, handledBy: string | null): Promise<ContentReport | undefined>;
  people(ids: string[]): Promise<Person[]>;
  contextTitle(contextType: ReportContextType | null, contextId: string | null): Promise<string | null>;
  /** The users row an admin's sign-in belongs to, for handled_by. */
  handlerId(claims: { sub?: string; email?: string }): Promise<string | null>;
  userExists(id: string): Promise<boolean>;
  block(blockerId: string, blockedId: string): Promise<void>;
  unblock(blockerId: string, blockedId: string): Promise<void>;
  listBlocked(blockerId: string): Promise<BlockedMemberRow[]>;
}

export function fullName(person: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  return [person?.firstName, person?.lastName].filter(Boolean).join(" ").trim();
}

/** First name and last initial, as on public community profiles. */
export function shortName(person: { firstName?: string | null; lastName?: string | null }): string {
  const first = (person.firstName || "").trim();
  const initial = person.lastName?.trim() ? `${person.lastName.trim()[0]}.` : "";
  return [first, initial].filter(Boolean).join(" ") || "Member";
}

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > SNAPSHOT_LIMIT ? `${trimmed.slice(0, SNAPSHOT_LIMIT)}…` : trimmed;
}

function describeProposal(proposal: unknown): string {
  if (!proposal || typeof proposal !== "object") return "Proposed terms";
  const parts = Object.entries(proposal as Record<string, unknown>)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${key}: ${String(value)}`);
  return parts.length ? `Proposed terms (${parts.join(", ")})` : "Proposed terms";
}

export function profileSnapshot(profile: NonNullable<Awaited<ReturnType<ReportTargetLookup["profile"]>>>): string {
  const lines = [`Name: ${fullName(profile) || "(no name)"}`];
  if (profile.displayName && profile.displayName !== fullName(profile)) lines.push(`Shown as: ${profile.displayName}`);
  if (profile.location) lines.push(`Location: ${profile.location}`);
  if (profile.occupation) lines.push(`Occupation: ${profile.occupation}`);
  if (profile.bio) lines.push(`Bio: ${profile.bio}`);
  return lines.join("\n");
}

/**
 * Who a report is about, where it was posted and what it said, read from the
 * stored row. A private event message or a deal room message can only be
 * reported by someone who could read it; anything else reads as not found, so
 * the endpoint can't be used to probe for messages.
 */
export async function resolveReportTarget(
  lookup: ReportTargetLookup,
  reporterId: string,
  targetType: ReportTargetType,
  targetId: string,
): Promise<ReportTargetResolution> {
  const notFound = { ok: false as const, status: 404 as const, message: "We couldn't find that. It may have been removed." };
  let target: ResolvedReportTarget;

  if (targetType === "event_message") {
    const row = await lookup.eventMessage(targetId);
    if (!row) return notFound;
    if (row.isPrivate && reporterId !== row.userId && reporterId !== row.recipientId) return notFound;
    target = {
      reportedUserId: row.userId,
      contextType: "experience",
      contextId: row.experienceId,
      contentSnapshot: clip(row.message),
    };
  } else if (targetType === "group_message") {
    const row = await lookup.groupMessage(targetId);
    if (!row) return notFound;
    target = {
      reportedUserId: row.userId,
      contextType: "group",
      contextId: row.groupId,
      contentSnapshot: clip(row.content),
    };
  } else if (targetType === "deal_room_message") {
    const row = await lookup.dealRoomMessage(targetId);
    if (!row) return notFound;
    if (reporterId !== row.initiatorId && reporterId !== row.counterpartId) return notFound;
    if (!row.senderId || row.kind === "system") {
      return { ok: false, status: 400, message: "This message can't be reported." };
    }
    target = {
      reportedUserId: row.senderId,
      contextType: "deal_room",
      contextId: row.roomId,
      contentSnapshot: clip(row.body?.trim() ? row.body : describeProposal(row.proposal)),
    };
  } else {
    const profile = await lookup.profile(targetId);
    if (!profile) return notFound;
    target = {
      reportedUserId: profile.id,
      contextType: null,
      contextId: null,
      contentSnapshot: clip(profileSnapshot(profile)),
    };
  }

  if (target.reportedUserId === reporterId) {
    return { ok: false, status: 400, message: "You can't report yourself." };
  }
  return { ok: true, target };
}

/** Drops messages written by members the viewer blocked. Rows with no author (system notes) stay. */
export function withoutBlocked<T>(
  messages: T[],
  blocked: ReadonlySet<string>,
  authorOf: (message: T) => string | null | undefined,
): T[] {
  if (!blocked.size) return messages;
  return messages.filter((message) => {
    const author = authorOf(message);
    return !author || !blocked.has(author);
  });
}

function personOut(person: Person | null) {
  if (!person?.id) return null;
  return { id: person.id, name: fullName(person) || person.email || "Member", email: person.email, suspended: !!person.suspendedAt };
}

/** One row of GET /api/admin/reports, in the shape the admin Reports tab reads. */
export function toAdminReport(row: AdminReportRow) {
  const { report } = row;
  return {
    id: report.id,
    reason: report.reason,
    details: report.details,
    status: report.status,
    createdAt: report.createdAt,
    targetType: report.targetType,
    targetId: report.targetId,
    contextType: report.contextType,
    contextId: report.contextId,
    contextTitle: row.contextTitle,
    contentSnapshot: report.contentSnapshot,
    reporter: personOut(row.reporter),
    reportedUser: personOut(row.reportedUser),
    handledBy: report.handledBy,
    handledAt: report.handledAt,
  };
}

const PLACE_LABELS: Record<ReportContextType, string> = {
  experience: "Event chat",
  group: "Group chat",
  deal_room: "Deal room",
};

export function describeReportPlace(
  targetType: ReportTargetType,
  contextType: ReportContextType | null,
  contextTitle: string | null,
): string {
  if (targetType === "profile" || !contextType) return "Member profile";
  return contextTitle ? `${PLACE_LABELS[contextType]}: ${contextTitle}` : PLACE_LABELS[contextType];
}

/** Emails the team about a new report. Never throws into the request. */
export async function emailReport(store: ReportStore, report: ContentReport): Promise<void> {
  const [people, contextTitle] = await Promise.all([
    store.people([report.reporterId, report.reportedUserId]),
    store.contextTitle(report.contextType, report.contextId),
  ]);
  const byId = new Map(people.map((person) => [person.id, person]));
  const label = (id: string) => {
    const person = byId.get(id);
    const name = fullName(person) || "A member";
    return person?.email ? `${name} (${person.email})` : name;
  };
  await notificationService.sendContentReportEmail({
    to: process.env.REPORTS_EMAIL || "hello@greatexperiences.ai",
    reason: REPORT_REASON_LABELS[report.reason as ReportReason] || report.reason,
    details: report.details,
    contentSnapshot: report.contentSnapshot,
    reporter: label(report.reporterId),
    reportedUser: label(report.reportedUserId),
    where: describeReportPlace(report.targetType, report.contextType, contextTitle),
    adminUrl: `${getConfiguredPublicAppBaseUrl()}/admin`,
  });
}

function isMissingTable(error: any): boolean {
  return error?.code === "42P01" || error?.cause?.code === "42P01";
}

let warnedMissingTable = false;
function warnMissingTable() {
  if (warnedMissingTable) return;
  warnedMissingTable = true;
  console.warn("[blocks] user_blocks table is missing; run `npm run db:push`. Blocking is off until then.");
}

/**
 * The members this viewer blocked. Chats keep working (unfiltered) if the
 * table has not been pushed yet, rather than every chat failing.
 */
export async function blockedUserIds(viewerId: string | null | undefined): Promise<Set<string>> {
  if (!viewerId) return new Set();
  try {
    const rows = await db
      .select({ id: userBlocks.blockedId })
      .from(userBlocks)
      .where(eq(userBlocks.blockerId, viewerId));
    return new Set(rows.map((row) => row.id));
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    warnMissingTable();
    return new Set();
  }
}

/** True when either member blocked the other: no new private messages between them. */
export async function isBlockedEitherWay(a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  try {
    const rows = await db
      .select({ blockerId: userBlocks.blockerId })
      .from(userBlocks)
      .where(or(
        and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)),
        and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a)),
      ))
      .limit(1);
    return rows.length > 0;
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    warnMissingTable();
    return false;
  }
}

export const BLOCKED_MESSAGE = "You can't message this member.";

const reporterUser = alias(users, "reporter");
const reportedUser = alias(users, "reported_user");

export const dbReportStore: ReportStore = {
  async eventMessage(id) {
    const [row] = await db
      .select({
        userId: experienceMessages.userId,
        experienceId: experienceMessages.experienceId,
        message: experienceMessages.message,
        isPrivate: experienceMessages.isPrivate,
        recipientId: experienceMessages.recipientId,
      })
      .from(experienceMessages)
      .where(eq(experienceMessages.id, id))
      .limit(1);
    return row;
  },

  async groupMessage(id) {
    const [row] = await db
      .select({
        userId: communityGroupMessages.userId,
        groupId: communityGroupMessages.groupId,
        content: communityGroupMessages.content,
      })
      .from(communityGroupMessages)
      .where(eq(communityGroupMessages.id, id))
      .limit(1);
    return row;
  },

  async dealRoomMessage(id) {
    const [row] = await db
      .select({
        senderId: dealRoomMessages.senderId,
        roomId: dealRoomMessages.roomId,
        kind: dealRoomMessages.kind,
        body: dealRoomMessages.body,
        proposal: dealRoomMessages.proposal,
        initiatorId: dealRooms.initiatorId,
        counterpartId: dealRooms.counterpartId,
      })
      .from(dealRoomMessages)
      .innerJoin(dealRooms, eq(dealRooms.id, dealRoomMessages.roomId))
      .where(eq(dealRoomMessages.id, id))
      .limit(1);
    return row;
  },

  async profile(userId) {
    const [row] = await db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        displayName: participantProfiles.displayName,
        location: participantProfiles.location,
        occupation: participantProfiles.occupation,
        bio: participantProfiles.bio,
      })
      .from(users)
      .leftJoin(participantProfiles, eq(participantProfiles.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);
    return row;
  },

  async createReportOnce(values) {
    return db.transaction(async (tx) => {
      // Serialises a double tap on the same target, so it stays one report.
      const key = `${values.reporterId}:${values.targetType}:${values.targetId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
      const [existing] = await tx
        .select()
        .from(contentReports)
        .where(and(
          eq(contentReports.reporterId, values.reporterId),
          eq(contentReports.targetType, values.targetType),
          eq(contentReports.targetId, values.targetId),
          eq(contentReports.status, "open"),
        ))
        .limit(1);
      if (existing) return { report: existing, created: false };
      const [report] = await tx.insert(contentReports).values(values).returning();
      return { report, created: true };
    });
  },

  async listReports(status) {
    const rows = await db
      .select({
        report: contentReports,
        reporter: {
          id: reporterUser.id,
          firstName: reporterUser.firstName,
          lastName: reporterUser.lastName,
          email: reporterUser.email,
        },
        reportedUser: {
          id: reportedUser.id,
          firstName: reportedUser.firstName,
          lastName: reportedUser.lastName,
          email: reportedUser.email,
          suspendedAt: reportedUser.suspendedAt,
        },
        experienceTitle: experiences.title,
        groupName: communityGroups.name,
        dealRoomTitle: dealRooms.title,
      })
      .from(contentReports)
      .leftJoin(reporterUser, eq(reporterUser.id, contentReports.reporterId))
      .leftJoin(reportedUser, eq(reportedUser.id, contentReports.reportedUserId))
      .leftJoin(experiences, and(
        eq(contentReports.contextType, "experience"),
        eq(experiences.id, contentReports.contextId),
      ))
      .leftJoin(communityGroups, and(
        eq(contentReports.contextType, "group"),
        eq(communityGroups.id, contentReports.contextId),
      ))
      .leftJoin(dealRooms, and(
        eq(contentReports.contextType, "deal_room"),
        eq(dealRooms.id, contentReports.contextId),
      ))
      .where(status ? eq(contentReports.status, status) : undefined)
      .orderBy(desc(contentReports.createdAt));
    return rows.map((row) => ({
      report: row.report,
      reporter: row.reporter,
      reportedUser: row.reportedUser,
      contextTitle: row.experienceTitle ?? row.groupName ?? row.dealRoomTitle ?? null,
    }));
  },

  async getReport(id) {
    const [report] = await db.select().from(contentReports).where(eq(contentReports.id, id)).limit(1);
    return report;
  },

  async dismissReport(id, handledBy) {
    const [report] = await db
      .update(contentReports)
      .set({ status: "dismissed", handledBy, handledAt: new Date() })
      .where(eq(contentReports.id, id))
      .returning();
    return report;
  },

  async removeReportedContent(report, handledBy) {
    return db.transaction(async (tx) => {
      if (report.targetType === "event_message") {
        await tx.delete(experienceMessages).where(eq(experienceMessages.id, report.targetId));
      } else if (report.targetType === "group_message") {
        const deleted = await tx
          .delete(communityGroupMessages)
          .where(eq(communityGroupMessages.id, report.targetId))
          .returning({ groupId: communityGroupMessages.groupId });
        if (deleted[0]) {
          await tx
            .update(communityGroups)
            .set({ messageCount: sql`greatest(coalesce(${communityGroups.messageCount}, 0) - 1, 0)` })
            .where(eq(communityGroups.id, deleted[0].groupId));
        }
      } else if (report.targetType === "deal_room_message") {
        await tx.delete(dealRoomMessages).where(eq(dealRoomMessages.id, report.targetId));
      }
      // A profile is marked removed and nothing is deleted; suspending the
      // member is a separate admin action.
      const handledAt = new Date();
      await tx
        .update(contentReports)
        .set({ status: "removed", handledBy, handledAt })
        .where(and(
          eq(contentReports.targetType, report.targetType),
          eq(contentReports.targetId, report.targetId),
          eq(contentReports.status, "open"),
        ));
      const [updated] = await tx
        .update(contentReports)
        .set({ status: "removed", handledBy, handledAt })
        .where(eq(contentReports.id, report.id))
        .returning();
      return updated;
    });
  },

  async people(ids) {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (!unique.length) return [];
    return db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email })
      .from(users)
      .where(inArray(users.id, unique));
  },

  async contextTitle(contextType, contextId) {
    if (!contextType || !contextId) return null;
    if (contextType === "experience") {
      const [row] = await db.select({ title: experiences.title }).from(experiences).where(eq(experiences.id, contextId)).limit(1);
      return row?.title ?? null;
    }
    if (contextType === "group") {
      const [row] = await db.select({ title: communityGroups.name }).from(communityGroups).where(eq(communityGroups.id, contextId)).limit(1);
      return row?.title ?? null;
    }
    const [row] = await db.select({ title: dealRooms.title }).from(dealRooms).where(eq(dealRooms.id, contextId)).limit(1);
    return row?.title ?? null;
  },

  async handlerId(claims) {
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    const user = (claims.sub ? await storage.getUser(claims.sub) : undefined)
      ?? (email ? await storage.getUserByEmail(email) : undefined);
    return user?.id ?? null;
  },

  async userExists(id) {
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    return !!row;
  },

  async block(blockerId, blockedId) {
    await db.insert(userBlocks).values({ blockerId, blockedId }).onConflictDoNothing();
  },

  async unblock(blockerId, blockedId) {
    await db
      .delete(userBlocks)
      .where(and(eq(userBlocks.blockerId, blockerId), eq(userBlocks.blockedId, blockedId)));
  },

  async listBlocked(blockerId) {
    return db
      .select({
        userId: userBlocks.blockedId,
        firstName: users.firstName,
        lastName: users.lastName,
        profileImageUrl: users.profileImageUrl,
        blockedAt: userBlocks.createdAt,
      })
      .from(userBlocks)
      .innerJoin(users, eq(users.id, userBlocks.blockedId))
      .where(eq(userBlocks.blockerId, blockerId))
      .orderBy(desc(userBlocks.createdAt));
  },
};

export type ReportRouteDeps = {
  store?: ReportStore;
  /** Sends the team email; failures are logged, never returned to the member. */
  notify?: (report: ContentReport) => Promise<void>;
  isAuthenticated?: RequestHandler;
};

export function registerReportRoutes(
  app: Express,
  isAdmin: (req: any) => Promise<boolean>,
  deps: ReportRouteDeps = {},
) {
  const store = deps.store ?? dbReportStore;
  const notify = deps.notify ?? ((report: ContentReport) => emailReport(store, report));
  const signedIn = deps.isAuthenticated ?? requireSignIn;
  const memberId = (req: any): string | undefined => req.user?.claims?.sub;

  app.post("/api/reports", signedIn, async (req: any, res) => {
    try {
      const reporterId = memberId(req);
      if (!reporterId) return res.status(401).json({ message: "Unauthorized" });
      const parsed = reportPayloadSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: "Choose a reason for the report.", issues: parsed.error.issues });
      }
      const { targetType, targetId, reason, details } = parsed.data;
      const resolution = await resolveReportTarget(store, reporterId, targetType, targetId);
      if (!resolution.ok) return res.status(resolution.status).json({ message: resolution.message });

      const { report, created } = await store.createReportOnce({
        reporterId,
        targetType,
        targetId,
        reason,
        details,
        ...resolution.target,
      });
      if (created) {
        Promise.resolve()
          .then(() => notify(report))
          .catch((error) => console.error(`[reports] Report ${report.id} saved, but the team email failed:`, error));
      }
      res.status(created ? 201 : 200).json({ id: report.id, status: report.status, alreadyReported: !created });
    } catch (error) {
      console.error("[reports] Error creating report:", error);
      res.status(500).json({ message: "We couldn't send your report. Please try again." });
    }
  });

  app.get("/api/blocks", signedIn, async (req: any, res) => {
    try {
      const blockerId = memberId(req);
      if (!blockerId) return res.status(401).json({ message: "Unauthorized" });
      const rows = await store.listBlocked(blockerId);
      res.json(rows.map((row) => ({
        userId: row.userId,
        name: shortName(row),
        profileImageUrl: row.profileImageUrl,
        blockedAt: row.blockedAt,
      })));
    } catch (error) {
      console.error("[blocks] Error listing blocked members:", error);
      res.status(500).json({ message: "We couldn't load your blocked members." });
    }
  });

  app.post("/api/blocks", signedIn, async (req: any, res) => {
    try {
      const blockerId = memberId(req);
      if (!blockerId) return res.status(401).json({ message: "Unauthorized" });
      const parsed = blockPayloadSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: "Choose a member to block." });
      const blockedId = parsed.data.userId;
      if (blockedId === blockerId) return res.status(400).json({ message: "You can't block yourself." });
      if (!(await store.userExists(blockedId))) return res.status(404).json({ message: "That member no longer exists." });
      await store.block(blockerId, blockedId);
      res.status(201).json({ userId: blockedId, blocked: true });
    } catch (error) {
      console.error("[blocks] Error blocking member:", error);
      res.status(500).json({ message: "We couldn't block this member. Please try again." });
    }
  });

  app.delete("/api/blocks/:userId", signedIn, async (req: any, res) => {
    try {
      const blockerId = memberId(req);
      if (!blockerId) return res.status(401).json({ message: "Unauthorized" });
      await store.unblock(blockerId, String(req.params.userId));
      res.json({ userId: req.params.userId, blocked: false });
    } catch (error) {
      console.error("[blocks] Error unblocking member:", error);
      res.status(500).json({ message: "We couldn't unblock this member. Please try again." });
    }
  });

  const requireAdmin = async (req: any, res: any): Promise<boolean> => {
    if (!memberId(req)) {
      res.status(401).json({ message: "Unauthorized" });
      return false;
    }
    if (!(await isAdmin(req))) {
      res.status(403).json({ message: "Admin access required" });
      return false;
    }
    return true;
  };

  app.get("/api/admin/reports", signedIn, async (req: any, res) => {
    try {
      if (!(await requireAdmin(req, res))) return;
      const raw = typeof req.query.status === "string" ? req.query.status.trim() : "";
      if (raw && !(REPORT_STATUSES as readonly string[]).includes(raw)) {
        return res.status(400).json({ message: "status must be open, dismissed or removed" });
      }
      const rows = await store.listReports((raw || undefined) as ReportStatus | undefined);
      res.json(rows.map(toAdminReport));
    } catch (error) {
      console.error("[reports] Error listing reports:", error);
      res.status(500).json({ message: "Failed to load reports" });
    }
  });

  app.post("/api/admin/reports/:id/dismiss", signedIn, async (req: any, res) => {
    try {
      if (!(await requireAdmin(req, res))) return;
      const report = await store.getReport(req.params.id);
      if (!report) return res.status(404).json({ message: "Report not found" });
      if (report.status === "removed") {
        return res.status(409).json({ message: "This report's content was already removed." });
      }
      const updated = report.status === "dismissed"
        ? report
        : await store.dismissReport(report.id, await store.handlerId(req.user?.claims ?? {}));
      res.json({ id: report.id, status: updated?.status, handledBy: updated?.handledBy, handledAt: updated?.handledAt });
    } catch (error) {
      console.error("[reports] Error dismissing report:", error);
      res.status(500).json({ message: "Failed to dismiss report" });
    }
  });

  app.post("/api/admin/reports/:id/remove", signedIn, async (req: any, res) => {
    try {
      if (!(await requireAdmin(req, res))) return;
      const report = await store.getReport(req.params.id);
      if (!report) return res.status(404).json({ message: "Report not found" });
      const updated = report.status === "removed"
        ? report
        : await store.removeReportedContent(report, await store.handlerId(req.user?.claims ?? {}));
      res.json({ id: report.id, status: updated?.status, handledBy: updated?.handledBy, handledAt: updated?.handledAt });
    } catch (error) {
      console.error("[reports] Error removing reported content:", error);
      res.status(500).json({ message: "Failed to remove reported content" });
    }
  });
}
