import { sql } from "drizzle-orm";
import { index, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";
import { users } from "./schema";

/**
 * One row per phone with the Great app: its Firebase Cloud Messaging token and
 * the member signed in on it. The app hands the token to the site after sign-in
 * (client/src/components/AppPushTokenSync.tsx); signing out on that phone, or a
 * token Firebase reports as gone, removes the row. Used for personal
 * notifications: to one member, or to everyone in a city or with an interest.
 */
export const pushTokens = pgTable(
  "push_tokens",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    token: varchar("token", { length: 4096 }).notNull().unique(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: varchar("platform", { enum: ["ios", "android"] }).notNull(),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [index("push_tokens_user_idx").on(table.userId)],
);

export type PushToken = typeof pushTokens.$inferSelect;
