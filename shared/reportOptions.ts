import { z } from "zod";

/**
 * Report and block (App Store guideline 1.2): the values a report can take.
 *
 * Kept apart from the tables in shared/reports.ts so the client can import the
 * reason list without pulling in the database schema.
 */
export const REPORT_TARGET_TYPES = ["event_message", "group_message", "deal_room_message", "profile"] as const;
export const REPORT_CONTEXT_TYPES = ["experience", "group", "deal_room"] as const;
export const REPORT_REASONS = ["spam", "harassment", "hate", "sexual", "violence", "other"] as const;
export const REPORT_STATUSES = ["open", "dismissed", "removed"] as const;

export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];
export type ReportContextType = (typeof REPORT_CONTEXT_TYPES)[number];
export type ReportReason = (typeof REPORT_REASONS)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  spam: "Spam or scam",
  harassment: "Harassment or bullying",
  hate: "Hate speech",
  sexual: "Sexual content",
  violence: "Violence or threats",
  other: "Something else",
};

/**
 * What a member sends. Only the target and the reason: who wrote it, where it
 * was posted and what it said are read from the stored row on the server.
 * Unknown keys (a reportedUserId, a snapshot) are stripped, not trusted.
 */
export const reportPayloadSchema = z.object({
  targetType: z.enum(REPORT_TARGET_TYPES),
  targetId: z.string().trim().min(1).max(200),
  reason: z.enum(REPORT_REASONS),
  details: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((value) => value || null),
});

export type ReportPayload = z.infer<typeof reportPayloadSchema>;

export const blockPayloadSchema = z.object({
  userId: z.string().trim().min(1).max(200),
});
