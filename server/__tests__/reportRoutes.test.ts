import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportPayloadSchema } from "@shared/reportOptions";

// Report and block for App Store guideline 1.2. The route module is exercised
// through an in-memory store: no database, no mail.
vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: {} }));
vi.mock("../notifications", () => ({ notificationService: { sendContentReportEmail: vi.fn() } }));
vi.mock("../supabaseAuth", () => ({ isAuthenticated: (_req: any, _res: any, next: any) => next() }));

const { notificationService } = await import("../notifications");
const {
  describeReportPlace,
  emailReport,
  registerReportRoutes,
  resolveReportTarget,
  toAdminReport,
  withoutBlocked,
} = await import("../reportRoutes");
type ReportStore = import("../reportRoutes").ReportStore;

const MESSAGES = {
  eventPublic: { userId: "sam", experienceId: "exp-1", message: "Buy followers at spam.example", isPrivate: false, recipientId: null },
  eventPrivate: { userId: "sam", experienceId: "exp-1", message: "a private word", isPrivate: true, recipientId: "alex" },
  group: { userId: "sam", groupId: "group-1", content: "group insult" },
  deal: { senderId: "venue-owner", roomId: "room-1", kind: "message", body: "deal room abuse", proposal: {}, initiatorId: "alex", counterpartId: "venue-owner" },
  dealProposal: { senderId: "venue-owner", roomId: "room-1", kind: "proposal", body: null, proposal: { model: "revenue_share", value: 20 }, initiatorId: "alex", counterpartId: "venue-owner" },
  dealSystem: { senderId: "alex", roomId: "room-1", kind: "system", body: "Terms accepted", proposal: {}, initiatorId: "alex", counterpartId: "venue-owner" },
};

function makeReport(overrides: Record<string, unknown> = {}) {
  return {
    id: "report-1",
    reporterId: "alex",
    reportedUserId: "sam",
    targetType: "event_message",
    targetId: "msg-1",
    contextType: "experience",
    contextId: "exp-1",
    contentSnapshot: "Buy followers at spam.example",
    reason: "spam",
    details: null,
    status: "open",
    handledBy: null,
    handledAt: null,
    createdAt: new Date("2026-11-27T10:00:00Z"),
    ...overrides,
  } as any;
}

function makeStore(overrides: Partial<ReportStore> = {}): ReportStore {
  return {
    eventMessage: vi.fn(async (id: string) =>
      id === "msg-1" ? MESSAGES.eventPublic : id === "msg-private" ? MESSAGES.eventPrivate : undefined),
    groupMessage: vi.fn(async (id: string) => (id === "group-msg" ? MESSAGES.group : undefined)),
    dealRoomMessage: vi.fn(async (id: string) =>
      id === "deal-msg" ? MESSAGES.deal
        : id === "deal-proposal" ? MESSAGES.dealProposal
          : id === "deal-system" ? MESSAGES.dealSystem
            : undefined),
    profile: vi.fn(async (id: string) =>
      id === "sam"
        ? { id: "sam", firstName: "Sam", lastName: "Troll", displayName: "Sam T.", location: "Amsterdam", occupation: "Spammer", bio: "Rude bio" }
        : id === "alex" ? { id: "alex", firstName: "Alex", lastName: null } : undefined),
    createReportOnce: vi.fn(async (values: any) => ({ report: makeReport(values), created: true })),
    listReports: vi.fn(async () => []),
    getReport: vi.fn(async () => makeReport()),
    dismissReport: vi.fn(async (id: string, handledBy: string | null) =>
      makeReport({ id, status: "dismissed", handledBy, handledAt: new Date("2026-11-28T09:00:00Z") })),
    removeReportedContent: vi.fn(async (report: any, handledBy: string | null) =>
      ({ ...report, status: "removed", handledBy, handledAt: new Date("2026-11-28T09:00:00Z") })),
    people: vi.fn(async () => []),
    contextTitle: vi.fn(async () => null),
    handlerId: vi.fn(async () => "admin-db-id"),
    userExists: vi.fn(async (id: string) => id === "sam"),
    block: vi.fn(async () => {}),
    unblock: vi.fn(async () => {}),
    listBlocked: vi.fn(async () => []),
    ...overrides,
  };
}

/** Collects the handlers registerReportRoutes adds, so each can be called directly. */
function routesFor(store: ReportStore, options: { admin?: boolean; notify?: (report: any) => Promise<void> } = {}) {
  const routes = new Map<string, (req: any, res: any) => Promise<unknown>>();
  const add = (method: string) => (path: string, ...handlers: any[]) => {
    routes.set(`${method} ${path}`, handlers[handlers.length - 1]);
  };
  const app = { get: add("GET"), post: add("POST"), delete: add("DELETE") } as any;
  const notify = options.notify ?? vi.fn(async () => {});
  registerReportRoutes(app, async () => !!options.admin, { store, notify, isAuthenticated: (_r, _s, next) => next() });
  return {
    notify,
    async call(key: string, req: { body?: any; params?: any; query?: any; userId?: string } = {}) {
      const handler = routes.get(key);
      if (!handler) throw new Error(`No route ${key}`);
      const res = {
        statusCode: 200,
        body: undefined as any,
        status(code: number) { this.statusCode = code; return this; },
        json(body: any) { this.body = body; return this; },
      };
      await handler({
        body: req.body,
        params: req.params ?? {},
        query: req.query ?? {},
        user: { claims: { sub: req.userId ?? "alex", email: "alex@example.com" } },
      }, res);
      return res;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("report payload", () => {
  it("accepts a target and a reason, and turns blank details into null", () => {
    const parsed = reportPayloadSchema.parse({ targetType: "event_message", targetId: " msg-1 ", reason: "spam", details: "   " });
    expect(parsed).toEqual({ targetType: "event_message", targetId: "msg-1", reason: "spam", details: null });
  });

  it("strips the reported member and text a client tries to supply", () => {
    const parsed = reportPayloadSchema.parse({
      targetType: "group_message", targetId: "group-msg", reason: "hate",
      reportedUserId: "someone-else", contentSnapshot: "words they never wrote", contextId: "other",
    });
    expect(parsed).not.toHaveProperty("reportedUserId");
    expect(parsed).not.toHaveProperty("contentSnapshot");
    expect(parsed).not.toHaveProperty("contextId");
  });

  it.each([
    { targetType: "event_message", targetId: "msg-1", reason: "rude" },
    { targetType: "comment", targetId: "msg-1", reason: "spam" },
    { targetType: "profile", targetId: "", reason: "spam" },
    { targetType: "profile", targetId: "sam", reason: "other", details: "x".repeat(1001) },
    {},
  ])("rejects %j", (payload) => {
    expect(reportPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("resolveReportTarget", () => {
  const store = makeStore();

  it("takes the author, the event and the text from the stored event message", async () => {
    await expect(resolveReportTarget(store, "alex", "event_message", "msg-1")).resolves.toEqual({
      ok: true,
      target: { reportedUserId: "sam", contextType: "experience", contextId: "exp-1", contentSnapshot: "Buy followers at spam.example" },
    });
  });

  it("lets only the two people in a private message report it", async () => {
    expect((await resolveReportTarget(store, "alex", "event_message", "msg-private")).ok).toBe(true);
    await expect(resolveReportTarget(store, "stranger", "event_message", "msg-private")).resolves.toMatchObject({ ok: false, status: 404 });
  });

  it("reads group messages with the group as context", async () => {
    await expect(resolveReportTarget(store, "alex", "group_message", "group-msg")).resolves.toEqual({
      ok: true,
      target: { reportedUserId: "sam", contextType: "group", contextId: "group-1", contentSnapshot: "group insult" },
    });
  });

  it("reads deal room messages for the room's two sides only", async () => {
    await expect(resolveReportTarget(store, "alex", "deal_room_message", "deal-msg")).resolves.toEqual({
      ok: true,
      target: { reportedUserId: "venue-owner", contextType: "deal_room", contextId: "room-1", contentSnapshot: "deal room abuse" },
    });
    await expect(resolveReportTarget(store, "stranger", "deal_room_message", "deal-msg")).resolves.toMatchObject({ ok: false, status: 404 });
  });

  it("describes a proposal with no text and refuses system notes", async () => {
    const proposal = await resolveReportTarget(store, "alex", "deal_room_message", "deal-proposal");
    expect(proposal.ok && proposal.target.contentSnapshot).toBe("Proposed terms (model: revenue_share, value: 20)");
    await expect(resolveReportTarget(store, "venue-owner", "deal_room_message", "deal-system")).resolves.toMatchObject({ ok: false, status: 400 });
  });

  it("summarises a profile and has no context", async () => {
    const result = await resolveReportTarget(store, "alex", "profile", "sam");
    expect(result).toMatchObject({ ok: true, target: { reportedUserId: "sam", contextType: null, contextId: null } });
    expect(result.ok && result.target.contentSnapshot).toBe(
      "Name: Sam Troll\nShown as: Sam T.\nLocation: Amsterdam\nOccupation: Spammer\nBio: Rude bio",
    );
  });

  it("refuses reports on yourself and on things that are gone", async () => {
    await expect(resolveReportTarget(store, "sam", "event_message", "msg-1")).resolves.toEqual({
      ok: false, status: 400, message: "You can't report yourself.",
    });
    await expect(resolveReportTarget(store, "alex", "profile", "alex")).resolves.toMatchObject({ ok: false, status: 400 });
    await expect(resolveReportTarget(store, "alex", "group_message", "missing")).resolves.toMatchObject({ ok: false, status: 404 });
  });
});

describe("withoutBlocked", () => {
  const messages = [
    { id: 1, userId: "sam" },
    { id: 2, userId: "alex" },
    { id: 3, userId: null },
    { id: 4, userId: "sam" },
  ];

  it("drops messages from blocked members and keeps everyone else's", () => {
    expect(withoutBlocked(messages, new Set(["sam"]), (m) => m.userId).map((m) => m.id)).toEqual([2, 3]);
  });

  it("returns the list untouched when nobody is blocked", () => {
    expect(withoutBlocked(messages, new Set(), (m) => m.userId)).toBe(messages);
  });
});

describe("POST /api/reports", () => {
  let store: ReportStore;
  beforeEach(() => {
    store = makeStore();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("stores the server's copy of who wrote what, whatever the client sends", async () => {
    const { call, notify } = routesFor(store);
    const res = await call("POST /api/reports", {
      body: {
        targetType: "event_message", targetId: "msg-1", reason: "spam", details: "keeps posting links",
        reportedUserId: "innocent", contentSnapshot: "fabricated words", contextId: "elsewhere",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ id: "report-1", status: "open", alreadyReported: false });
    expect(store.createReportOnce).toHaveBeenCalledWith({
      reporterId: "alex",
      reportedUserId: "sam",
      targetType: "event_message",
      targetId: "msg-1",
      contextType: "experience",
      contextId: "exp-1",
      contentSnapshot: "Buy followers at spam.example",
      reason: "spam",
      details: "keeps posting links",
    });
    await flush();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("returns the open report again for a repeat, without a second email", async () => {
    store = makeStore({ createReportOnce: vi.fn(async () => ({ report: makeReport(), created: false })) });
    const { call, notify } = routesFor(store);
    const res = await call("POST /api/reports", { body: { targetType: "event_message", targetId: "msg-1", reason: "spam" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.alreadyReported).toBe(true);
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });

  it("still saves the report when the email fails", async () => {
    const { call } = routesFor(store, { notify: vi.fn(async () => { throw new Error("mail down"); }) });
    const res = await call("POST /api/reports", { body: { targetType: "profile", targetId: "sam", reason: "harassment" } });
    await flush();
    expect(res.statusCode).toBe(201);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("team email failed"), expect.any(Error));
  });

  it("rejects a bad payload and a report on yourself before saving anything", async () => {
    const { call } = routesFor(store);
    expect((await call("POST /api/reports", { body: { targetType: "event_message", targetId: "msg-1" } })).statusCode).toBe(400);
    const self = await call("POST /api/reports", { userId: "sam", body: { targetType: "event_message", targetId: "msg-1", reason: "spam" } });
    expect(self.statusCode).toBe(400);
    expect(store.createReportOnce).not.toHaveBeenCalled();
  });
});

describe("blocks", () => {
  it("blocks an existing member, but not yourself or nobody", async () => {
    const store = makeStore();
    const { call } = routesFor(store);
    expect((await call("POST /api/blocks", { body: { userId: "alex" } })).statusCode).toBe(400);
    expect((await call("POST /api/blocks", { body: { userId: "ghost" } })).statusCode).toBe(404);
    expect((await call("POST /api/blocks", { body: {} })).statusCode).toBe(400);
    const ok = await call("POST /api/blocks", { body: { userId: "sam" } });
    expect(ok.statusCode).toBe(201);
    expect(store.block).toHaveBeenCalledTimes(1);
    expect(store.block).toHaveBeenCalledWith("alex", "sam");
  });

  it("unblocks and lists blocked members by short name", async () => {
    const store = makeStore({
      listBlocked: vi.fn(async () => [
        { userId: "sam", firstName: "Sam", lastName: "Troll", profileImageUrl: null, blockedAt: new Date("2026-11-27T00:00:00Z") },
      ]),
    });
    const { call } = routesFor(store);
    expect((await call("DELETE /api/blocks/:userId", { params: { userId: "sam" } })).body).toEqual({ userId: "sam", blocked: false });
    expect(store.unblock).toHaveBeenCalledWith("alex", "sam");
    const list = await call("GET /api/blocks");
    expect(list.body).toEqual([
      { userId: "sam", name: "Sam T.", profileImageUrl: null, blockedAt: new Date("2026-11-27T00:00:00Z") },
    ]);
  });
});

describe("admin report endpoints", () => {
  it.each([
    ["GET /api/admin/reports", {}],
    ["POST /api/admin/reports/:id/dismiss", { params: { id: "report-1" } }],
    ["POST /api/admin/reports/:id/remove", { params: { id: "report-1" } }],
  ])("%s refuses members who are not admins", async (key, req) => {
    const store = makeStore();
    const { call } = routesFor(store, { admin: false });
    const res = await call(key, req);
    expect(res.statusCode).toBe(403);
    expect(store.listReports).not.toHaveBeenCalled();
    expect(store.getReport).not.toHaveBeenCalled();
  });

  it("lists reports in the agreed shape, filtered by status", async () => {
    const store = makeStore({
      listReports: vi.fn(async () => [{
        report: makeReport({ details: "links", status: "open" }),
        reporter: { id: "alex", firstName: "Alex", lastName: "Doe", email: "alex@example.com" },
        reportedUser: { id: "sam", firstName: null, lastName: null, email: "sam@example.com" },
        contextTitle: "Sunrise run",
      }]),
    });
    const { call } = routesFor(store, { admin: true });
    expect((await call("GET /api/admin/reports", { query: { status: "pending" } })).statusCode).toBe(400);
    const res = await call("GET /api/admin/reports", { query: { status: "open" } });
    expect(store.listReports).toHaveBeenCalledWith("open");
    expect(res.body).toEqual([{
      id: "report-1",
      reason: "spam",
      details: "links",
      status: "open",
      createdAt: new Date("2026-11-27T10:00:00Z"),
      targetType: "event_message",
      targetId: "msg-1",
      contextType: "experience",
      contextId: "exp-1",
      contextTitle: "Sunrise run",
      contentSnapshot: "Buy followers at spam.example",
      reporter: { id: "alex", name: "Alex Doe", email: "alex@example.com", suspended: false },
      reportedUser: { id: "sam", name: "sam@example.com", email: "sam@example.com", suspended: false },
      handledBy: null,
      handledAt: null,
    }]);
    await call("GET /api/admin/reports");
    expect(store.listReports).toHaveBeenLastCalledWith(undefined);
  });

  it("dismisses and removes, recording who handled it", async () => {
    const store = makeStore();
    const { call } = routesFor(store, { admin: true });
    const dismissed = await call("POST /api/admin/reports/:id/dismiss", { params: { id: "report-1" } });
    expect(store.dismissReport).toHaveBeenCalledWith("report-1", "admin-db-id");
    expect(dismissed.body).toMatchObject({ status: "dismissed", handledBy: "admin-db-id" });

    const removed = await call("POST /api/admin/reports/:id/remove", { params: { id: "report-1" } });
    expect(store.removeReportedContent).toHaveBeenCalledWith(expect.objectContaining({ id: "report-1" }), "admin-db-id");
    expect(removed.body).toMatchObject({ status: "removed", handledBy: "admin-db-id" });
  });

  it("does not dismiss a report whose content is already removed, and 404s an unknown one", async () => {
    const store = makeStore({ getReport: vi.fn(async (id: string) => (id === "gone" ? undefined : makeReport({ status: "removed" }))) });
    const { call } = routesFor(store, { admin: true });
    expect((await call("POST /api/admin/reports/:id/dismiss", { params: { id: "report-1" } })).statusCode).toBe(409);
    expect((await call("POST /api/admin/reports/:id/remove", { params: { id: "gone" } })).statusCode).toBe(404);
    expect(store.dismissReport).not.toHaveBeenCalled();
  });
});

describe("report email and admin labels", () => {
  it("names where it was posted", () => {
    expect(describeReportPlace("event_message", "experience", "Sunrise run")).toBe("Event chat: Sunrise run");
    expect(describeReportPlace("group_message", "group", null)).toBe("Group chat");
    expect(describeReportPlace("deal_room_message", "deal_room", "Venue deal")).toBe("Deal room: Venue deal");
    expect(describeReportPlace("profile", null, null)).toBe("Member profile");
  });

  it("emails the team the reason, the text, who reported whom, where, and the admin link", async () => {
    process.env.REPORTS_EMAIL = "reports@example.com";
    const store = makeStore({
      people: vi.fn(async () => [
        { id: "alex", firstName: "Alex", lastName: "Doe", email: "alex@example.com" },
        { id: "sam", firstName: "Sam", lastName: "Troll", email: "sam@example.com" },
      ]),
      contextTitle: vi.fn(async () => "Sunrise run"),
    });
    await emailReport(store, makeReport({ details: "third time today" }));
    expect(notificationService.sendContentReportEmail).toHaveBeenCalledWith({
      to: "reports@example.com",
      reason: "Spam or scam",
      details: "third time today",
      contentSnapshot: "Buy followers at spam.example",
      reporter: "Alex Doe (alex@example.com)",
      reportedUser: "Sam Troll (sam@example.com)",
      where: "Event chat: Sunrise run",
      adminUrl: expect.stringMatching(/\/admin$/),
    });
    delete process.env.REPORTS_EMAIL;
  });

  it("keeps a deleted reporter as null instead of breaking the list", () => {
    const row = toAdminReport({ report: makeReport(), reporter: null, reportedUser: null, contextTitle: null });
    expect(row.reporter).toBeNull();
    expect(row.reportedUser).toBeNull();
  });
});
