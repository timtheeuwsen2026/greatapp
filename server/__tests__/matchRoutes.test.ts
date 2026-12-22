import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: {} }));
vi.mock("../dealThreads", () => ({ ensureDealRoomRow: vi.fn(), tellAboutDeal: vi.fn() }));
vi.mock("../accountRoles", () => ({ rolesForUser: vi.fn() }));

import { promotableEventCards, registerMatchRoutes, type MatchLine, type MatchRoomRow, type MatchStore, type MatchTarget } from "../match";

// Tim, 14 Dec: a match opens the deal room at once, reuses it on a repeat,
// never matches you with yourself, and a venue with "Ask me first" gets a
// request it accepts in the room.

type Room = MatchRoomRow & { subjectType: string; subjectId: string; lines: MatchLine[] };

function fakeStore() {
  const rooms: Room[] = [];
  const decisions: Array<{ userId: string; cardType: string; cardId: string; decision: string; roomId?: string | null }> = [];
  const notices: Array<{ userId: string; title: string }> = [];
  const interests: string[] = [];
  const raro: MatchTarget = {
    type: "venue", id: "raro", ownerId: "rosa", ownerRole: "venue_provider", ownerName: "Raro Coffee",
    subjectType: "match", subjectId: "venue:raro", title: "Raro Coffee × Good Soles",
    venue: { id: "raro", name: "Raro Coffee", ownerId: "rosa", terms: ["€25 per hour for the space"], slots: [], askMeFirst: true },
  };
  const store: MatchStore = {
    rolesOf: async (userId) => (userId === "rosa" ? ["participant", "venue_provider"] : ["participant", "creator"]),
    async resolveTarget({ userId, type, id }) {
      if (type === "venue" && id === "raro") return raro;
      if (type === "venue" && id === "mine") return { ...raro, id: "mine", ownerId: userId, subjectId: "venue:mine" };
      if (type === "community" && id === "tim") {
        return {
          type, id, ownerId: "tim", ownerRole: "creator", ownerName: "Good Soles", subjectType: "match",
          subjectId: "venue:raro", title: "Raro Coffee × Good Soles", venue: { ...raro.venue!, askMeFirst: true },
        };
      }
      if (type === "collab_idea" && id === "idea1") {
        return { type, id, ownerId: "anna", ownerRole: "creator", ownerName: "Anna", subjectType: "collab_idea", subjectId: "idea1", title: "Sunrise swim", venue: null };
      }
      return null;
    },
    async findRoom(subjectType, subjectId, a, b) {
      return rooms.find((room) => room.subjectType === subjectType && room.subjectId === subjectId
        && ((room.initiatorId === a && room.counterpartId === b) || (room.initiatorId === b && room.counterpartId === a))) ?? null;
    },
    async openRoom(input) {
      const room: Room = {
        id: `room-${rooms.length + 1}`, initiatorId: input.initiatorId, counterpartId: input.counterpartId,
        matchStatus: input.matchStatus, status: "open", subjectType: input.subjectType, subjectId: input.subjectId, lines: input.lines,
      };
      rooms.push(room);
      return { room, created: true };
    },
    async setMatchStatus(roomId, status, line) {
      const room = rooms.find((entry) => entry.id === roomId)!;
      room.matchStatus = status;
      if (status === "declined") room.status = "closed";
      room.lines.push(line);
    },
    async recordDecision(userId, cardType, cardId, decision, roomId) {
      decisions.push({ userId, cardType, cardId, decision, roomId });
    },
    async recordIdeaInterest(ideaId) {
      interests.push(ideaId);
    },
    displayName: async (userId) => (userId === "rosa" ? "Raro Coffee" : "Good Soles"),
    async notify(notice) {
      notices.push({ userId: notice.userId, title: notice.title });
    },
    loadRoom: async (roomId) => rooms.find((room) => room.id === roomId) ?? null,
  };
  return { store, rooms, decisions, notices, interests };
}

let me = "tim";
function appWith(store: MatchStore, loadCards = vi.fn()) {
  const app = express();
  app.use(express.json());
  registerMatchRoutes(app, {
    isAuthenticated: (_req: any, _res: any, next: any) => next(),
    resolveCurrentUserId: () => me,
    store,
    loadCards,
  });
  return app;
}

describe("POST /api/match", () => {
  let fake: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    me = "tim";
    fake = fakeStore();
  });

  it("opens the deal room with the venue's terms first and returns its id", async () => {
    const res = await request(appWith(fake.store)).post("/api/match").send({ type: "venue", id: "raro", role: "creator" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ roomId: "room-1", created: true, requested: true });
    const room = fake.rooms[0];
    expect(room.lines[0]).toEqual(expect.objectContaining({ senderId: "rosa", kind: "message" }));
    expect(room.lines[0].body).toContain("Usual terms at Raro Coffee:\n• €25 per hour for the space");
    expect(room.lines[1].body).toMatch(/^Match request: Raro Coffee approves/);
    expect(fake.decisions).toEqual([expect.objectContaining({ userId: "tim", cardType: "venue", cardId: "raro", decision: "match", roomId: "room-1" })]);
    expect(fake.notices).toEqual([{ userId: "rosa", title: "Match request from Good Soles" }]);
  });

  it("reuses the room on a repeat match", async () => {
    const app = appWith(fake.store);
    const first = await request(app).post("/api/match").send({ type: "venue", id: "raro" });
    const again = await request(app).post("/api/match").send({ type: "venue", id: "raro" });
    expect(again.status).toBe(200);
    expect(again.body.roomId).toBe(first.body.roomId);
    expect(again.body.created).toBe(false);
    expect(fake.rooms).toHaveLength(1);
    expect(fake.notices).toHaveLength(1);
  });

  it("refuses matching yourself", async () => {
    const res = await request(appWith(fake.store)).post("/api/match").send({ type: "venue", id: "mine" });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("This one is yours");
    expect(fake.rooms).toHaveLength(0);
  });

  it("refuses a card type the role does not see, and a card that is gone", async () => {
    expect((await request(appWith(fake.store)).post("/api/match").send({ type: "event", id: "e1", role: "creator" })).status).toBe(400);
    expect((await request(appWith(fake.store)).post("/api/match").send({ type: "venue", id: "nope" })).status).toBe(404);
    expect((await request(appWith(fake.store)).post("/api/match").send({ type: "weird", id: "x" })).status).toBe(400);
  });

  it("a match back from the venue accepts the request in the same room", async () => {
    const app = appWith(fake.store);
    await request(app).post("/api/match").send({ type: "venue", id: "raro" });
    me = "rosa";
    const back = await request(app).post("/api/match").send({ type: "community", id: "tim", role: "venue_provider" });
    expect(back.body).toEqual({ roomId: "room-1", created: false, requested: false });
    expect(fake.rooms[0].matchStatus).toBe("accepted");
  });

  it("a collab idea opens a room per pair on the idea and records the interest", async () => {
    const res = await request(appWith(fake.store)).post("/api/match").send({ type: "collab_idea", id: "idea1" });
    expect(res.status).toBe(201);
    expect(fake.rooms[0]).toEqual(expect.objectContaining({ subjectType: "collab_idea", subjectId: "idea1", matchStatus: null }));
    expect(fake.rooms[0].lines.map((line) => line.body)).toEqual(["New match. Say hello and agree how you work together."]);
    expect(fake.interests).toEqual(["idea1"]);
  });
});

describe("answering a match request", () => {
  it("lets only the venue accept or decline", async () => {
    const fake = fakeStore();
    me = "tim";
    const app = appWith(fake.store);
    await request(app).post("/api/match").send({ type: "venue", id: "raro" });
    expect((await request(app).post("/api/match/rooms/room-1/answer").send({ accept: true })).status).toBe(403);
    me = "rosa";
    const res = await request(app).post("/api/match/rooms/room-1/answer").send({ accept: false });
    expect(res.body).toEqual({ matchStatus: "declined" });
    expect(fake.rooms[0].status).toBe("closed");
    expect((await request(app).post("/api/match/rooms/room-1/answer").send({ accept: true })).status).toBe(409);
  });
});

describe("skip and cards", () => {
  it("stores a skip for the person", async () => {
    const fake = fakeStore();
    me = "tim";
    const res = await request(appWith(fake.store)).post("/api/match/skip").send({ type: "brand", id: "acme" });
    expect(res.status).toBe(200);
    expect(fake.decisions).toEqual([expect.objectContaining({ userId: "tim", cardType: "brand", cardId: "acme", decision: "skip" })]);
    expect((await request(appWith(fake.store)).post("/api/match/skip").send({ type: "nope", id: "x" })).status).toBe(400);
  });

  it("loads the stack for the role in use", async () => {
    const loadCards = vi.fn().mockResolvedValue({ role: "creator", types: [], cards: [], starters: [] });
    const res = await request(appWith(fakeStore().store, loadCards)).get("/api/match/cards?role=creator");
    expect(res.status).toBe(200);
    expect(loadCards).toHaveBeenCalledWith("tim", "creator", null);
  });

  it("asks for the stack of the city in use (point 124)", async () => {
    const loadCards = vi.fn().mockResolvedValue({ role: "creator", types: [], cards: [], starters: [] });
    await request(appWith(fakeStore().store, loadCards)).get("/api/match/cards?role=creator&city=Amsterdam");
    expect(loadCards).toHaveBeenCalledWith("tim", "creator", "Amsterdam");
  });
});

describe("event cards for a promoter", () => {
  // 21 Dec, 20:00 in Barcelona. The run ended at 11:00 this morning; the
  // Promote page already left it out, Match showed it as the first card.
  const now = new Date("2026-12-21T19:00:00Z");
  const event = (id: string, extra: Record<string, unknown>) => ({
    id, slug: id, title: id, creatorId: "anna", coverImageUrl: null, city: "Barcelona",
    shortDescription: null, promoterEnabled: true, status: "published", maxParticipants: 10,
    startDate: "2026-12-21T00:00:00Z", startTime: "09:00", endTime: "11:00", ...extra,
  });

  it("shows only events the Promote page lists: not ended, not started, not full", async () => {
    const rows = [
      event("ended-this-morning", {}),
      event("started-this-evening", { startTime: "19:30", endTime: "22:00" }),
      event("tonight", { startTime: "21:30", endTime: "23:30" }),
      event("full-tomorrow", { startDate: "2026-12-22T00:00:00Z" }),
      event("tomorrow", { startDate: "2026-12-22T00:00:00Z", promoterEnabled: false }),
    ];
    const booked = async (id: string) => (id === "full-tomorrow" ? 10 : 2);
    const cards = await promotableEventCards(rows, booked, now);
    expect(cards.map((card) => card.id)).toEqual(["tonight", "tomorrow"]);
  });
});
