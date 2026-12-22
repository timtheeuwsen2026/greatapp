import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { QueryBuilder } from "drizzle-orm/pg-core";

vi.mock("../db", () => ({ db: {} }));
vi.mock("../supabaseAuth", () => ({ getSupabaseAdminClient: () => null }));

import { users } from "@shared/schema";
import { accountBusinessNames, accountCity, accountCount, accountHasParticipantProfile, accountInCity, accountLastBooking, registerAdminVisibilityRoutes, unfinishedSignups, type AuthLogin } from "../adminVisibility";
import { onlyCity } from "../adminCity";

// Tim, 21 Dec: PRTNBAR made an account and was "not visible anywhere".

const logins: AuthLogin[] = [
  { id: "l1", email: "Hello@PRTNBAR.test", created_at: "2026-12-18T10:00:00Z", user_metadata: { selected_role: "promoter", first_name: "Alex" } },
  { id: "l2", email: "rosa@raro.test", created_at: "2026-12-01T10:00:00Z", email_confirmed_at: "2026-12-01T10:05:00Z" },
  { id: "l3", email: "old@id.test", created_at: "2026-11-01T10:00:00Z" },
  { id: "l4", email: "confirmed@never.test", created_at: "2026-12-19T10:00:00Z", email_confirmed_at: "2026-12-19T10:05:00Z" },
  { id: "l5", email: null },
];
// Rosa by id; old@id.test has an account under another id, found by its email.
const accounts = [{ id: "l2", email: "rosa@raro.test" }, { id: "older", email: "OLD@id.test" }];

describe("unfinished sign-ups", () => {
  it("lists only logins without an account, newest first", () => {
    expect(unfinishedSignups(logins, accounts)).toEqual([
      { id: "l4", email: "confirmed@never.test", firstName: null, role: null, createdAt: "2026-12-19T10:00:00Z", emailConfirmed: true },
      { id: "l1", email: "hello@prtnbar.test", firstName: "Alex", role: "promoter", createdAt: "2026-12-18T10:00:00Z", emailConfirmed: false },
    ]);
    expect(unfinishedSignups(logins, accounts, "prtnbar").map((row) => row.id)).toEqual(["l1"]);
  });

  function appWith(isAdmin: boolean, sendFreshLink = vi.fn().mockResolvedValue(true)) {
    const app = express();
    app.use(express.json());
    registerAdminVisibilityRoutes(app, {
      isAuthenticated: (_req: any, _res: any, next: any) => next(),
      isAdmin: async () => isAdmin,
      sendFreshLink,
      loadLogins: async () => logins,
      loadAccounts: async () => accounts,
    });
    return { app, sendFreshLink };
  }

  it("is for admins only", async () => {
    const { app, sendFreshLink } = appWith(false);
    expect((await request(app).get("/api/admin/unfinished-signups")).status).toBe(403);
    expect((await request(app).post("/api/admin/unfinished-signups/resend").send({ email: "hello@prtnbar.test" })).status).toBe(403);
    expect(sendFreshLink).not.toHaveBeenCalled();
  });

  it("sends a new link only to someone on the list", async () => {
    const { app, sendFreshLink } = appWith(true);
    expect((await request(app).get("/api/admin/unfinished-signups")).body.items).toHaveLength(2);
    expect((await request(app).post("/api/admin/unfinished-signups/resend").send({ email: "HELLO@prtnbar.test " })).status).toBe(200);
    expect(sendFreshLink).toHaveBeenCalledWith(expect.anything(), "hello@prtnbar.test");
    expect((await request(app).post("/api/admin/unfinished-signups/resend").send({ email: "rosa@raro.test" })).status).toBe(404);
    expect(sendFreshLink).toHaveBeenCalledTimes(1);
  });
});

describe("the Users list", () => {
  // Drizzle drops the table name from columns in a one-table select, which
  // made every count compare a row with itself: 0 venues, 0 tickets for all.
  it("compares each count with the account, not with the counted row", () => {
    const { sql } = new QueryBuilder().select({
      id: users.id,
      city: accountCity(),
      names: accountBusinessNames(),
      venues: accountCount("venues"),
      active: accountCount("bookings", ["confirmed"]),
      last: accountLastBooking(),
      profile: accountHasParticipantProfile(),
    }).from(users).where(accountInCity("Barcelona")).toSQL();
    expect(sql).toContain('from "venues" t where t.created_by = "users"."id"');
    expect(sql).toContain('from "bookings" t where t.user_id = "users"."id"');
    expect(sql).not.toMatch(/(created_by|user_id)"? = "id"/);
  });
});

describe("rows without a city", () => {
  const rows = [{ city: "Barcelona" }, { city: "" }, { city: "Ubud" }, { city: null }];
  it("stay in every city where asked, so an unfinished draft is never invisible", () => {
    expect(onlyCity(rows, "Barcelona", (row) => row.city, { keepWithoutCity: true })).toEqual([{ city: "Barcelona" }, { city: "" }, { city: null }]);
    expect(onlyCity(rows, "Barcelona", (row) => row.city)).toEqual([{ city: "Barcelona" }]);
    expect(onlyCity(rows, null, (row) => row.city)).toHaveLength(4);
  });
});
