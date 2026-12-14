/**
 * Venues are approved automatically when onboarding is finished (Tim, 14 Dec:
 * "Yes, approve venues automatically when onboarding is finished, and keep the
 * admin option to revoke or edit").
 *
 * Finishing onboarding is the owner's submit (PATCH /api/venues/:id/submit)
 * on a draft that passes `venueSubmitProblems`. That draft is approved at
 * once, so the venue can open slots straight away (the slot gate in
 * server/venueSlotGate.ts only lets approved venues through).
 *
 * The admin keeps the last word. A venue an admin rejected or revoked is
 * "rejected"; sending it again goes back to review (pending) rather than
 * approving itself, or a revoke would last only until the owner pressed the
 * button again. A venue that is already waiting stays waiting: those are
 * decided by an admin, not by this rule.
 *
 * `reviewed_by` points at a user, so an automatic approval leaves it empty and
 * says so in the review notes, with the time in `reviewed_at`.
 */

export const VENUE_AUTO_APPROVED_NOTE = "Approved automatically when onboarding was finished.";

export type VenueSubmitOutcome = "approve" | "review" | "unchanged";

export function venueSubmitOutcome(venue: { status?: string | null }): VenueSubmitOutcome {
  const status = venue.status || "draft";
  if (status === "draft") return "approve";
  // Already live: submitting again must not take it off the lists.
  if (status === "approved") return "unchanged";
  return "review";
}

export function autoApprovedVenueUpdate(now: Date = new Date()) {
  return {
    status: "approved",
    approved: true,
    reviewedBy: null,
    reviewedAt: now,
    reviewNotes: VENUE_AUTO_APPROVED_NOTE,
    updatedAt: now,
  };
}

export function isAutoApprovedVenue(venue: { status?: string | null; reviewNotes?: string | null }): boolean {
  return venue.status === "approved" && venue.reviewNotes === VENUE_AUTO_APPROVED_NOTE;
}
