import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { users } from "./schema";
import { REPORT_CONTEXT_TYPES, REPORT_REASONS, REPORT_STATUSES, REPORT_TARGET_TYPES } from "./reportOptions";

// Report and block (App Store guideline 1.2). Re-exported from schema.ts, so
// drizzle-kit push picks these tables up with the rest. `users` is only read
// inside the reference callbacks, which keeps the circular import safe.

/**
 * A member flagged a message or a profile. The reported member, the place it
 * was posted and the text are copied from the stored row when the report is
 * made, so the snapshot stays readable after the message is removed.
 */
export const contentReports = pgTable(
  "content_reports",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    reporterId: varchar("reporter_id")
      .notNull()
      .references(() => users.id),
    reportedUserId: varchar("reported_user_id")
      .notNull()
      .references(() => users.id),
    targetType: varchar("target_type", { length: 30, enum: REPORT_TARGET_TYPES }).notNull(),
    /** The message id, or the member's user id for a profile. */
    targetId: varchar("target_id").notNull(),
    contextType: varchar("context_type", { length: 30, enum: REPORT_CONTEXT_TYPES }),
    contextId: varchar("context_id"),
    contentSnapshot: text("content_snapshot").notNull(),
    reason: varchar("reason", { length: 30, enum: REPORT_REASONS }).notNull(),
    details: text("details"),
    status: varchar("status", { length: 20, enum: REPORT_STATUSES }).notNull().default("open"),
    handledBy: varchar("handled_by").references(() => users.id, { onDelete: "set null" }),
    handledAt: timestamp("handled_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("content_reports_status_created_idx").on(table.status, table.createdAt),
    // Finds the open report a repeat tap returns, and every report a removal closes.
    index("content_reports_target_idx").on(table.targetType, table.targetId),
  ],
);

/** One member no longer sees another's messages; neither can message the other privately. */
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: varchar("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: varchar("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "user_blocks_pair_pk", columns: [table.blockerId, table.blockedId] }),
    index("user_blocks_blocked_idx").on(table.blockedId),
  ],
);

export type ContentReport = typeof contentReports.$inferSelect;
export type InsertContentReport = typeof contentReports.$inferInsert;
export type UserBlock = typeof userBlocks.$inferSelect;
