import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { userNotices } from "@shared/schema";

// "New offer: Sunrise run" sat unread in the venue's bell; Tim's message in
// the same room added "New message from Tim", also unread and leading to the
// same room. One unread notice per room is enough.

let unreadForRoom: Array<{ id: string }> = [];
let noticeConditions: unknown[] = [];
const inserted: Array<{ userId: string; title: string; link: string | null }> = [];
const pushes: string[] = [];

vi.mock("../db", () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: unknown) => ({
          limit: async () => {
            if (table === userNotices) {
              noticeConditions.push(condition);
              return unreadForRoom;
            }
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (row: any) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            inserted.push({ userId: row.userId, title: row.title, link: row.link });
            return [{ id: `notice-${inserted.length}` }];
          },
        }),
      }),
    }),
  },
}));
vi.mock("../storage", () => ({ storage: { getUser: async () => ({ id: "tim", firstName: "Tim" }) } }));
vi.mock("../pushRoutes", () => ({ sendPushToMember: async (userId: string) => { pushes.push(userId); } }));

const { noticeNewDealRoomMessage } = await import("../dealThreads");

const room = { id: "room-1", initiatorId: "tim", counterpartId: "rosa", title: "Sunrise run at Raro", experienceId: "e1" } as any;

beforeEach(() => {
  unreadForRoom = [];
  noticeConditions = [];
  inserted.length = 0;
  pushes.length = 0;
});

describe("a message in a deal room", () => {
  it("adds no second notice while one about the room is still unread", async () => {
    unreadForRoom = [{ id: "offer-notice" }];
    await noticeNewDealRoomMessage(room, "tim", "message");
    expect(inserted).toEqual([]);
    expect(pushes).toEqual([]);

    // It looked for the recipient's unread notices that lead to this room.
    const { sql, params } = new PgDialect().sqlToQuery(noticeConditions[0] as any);
    expect(sql).toContain('"read_at" is null');
    expect(params).toEqual(expect.arrayContaining(["rosa", "/deals/room-1"]));
  });

  it("tells the other side once there is no unread notice about the room", async () => {
    await noticeNewDealRoomMessage(room, "tim", "message");
    expect(inserted).toEqual([{ userId: "rosa", title: "New message from Tim", link: "/deals/room-1" }]);
    expect(pushes).toEqual(["rosa"]);
  });
});
