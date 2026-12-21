import { DEFAULT_TIME_ZONE, formatInZone } from "./eventTime";

/**
 * The refund policy of a venue's paid slot (Tim, point 122.4).
 *
 * The venue chooses one of two for each slot:
 *   - flexible: a participant who cancels at least `refundHours` before the
 *     start gets all their money back; later, nothing;
 *   - non_refundable: a participant who cancels or does not show up gets
 *     nothing back.
 * Whatever the policy, when the venue cancels a date everyone on it is
 * refunded in full (server/slotDateCancellation.ts).
 *
 * The participant accepts the policy and the house rules with a tick box at
 * checkout. The policy is stamped on the PaymentIntent then, and copied onto
 * the booking when it is made, so a later change of the slot never changes a
 * booking already paid for: cancelling always reads the booking's own copy.
 */

export const SLOT_REFUND_POLICIES = ["non_refundable", "flexible"] as const;
export type SlotRefundPolicy = (typeof SLOT_REFUND_POLICIES)[number];

export type SlotPolicySnapshot = { refundPolicy: SlotRefundPolicy; refundHours: number | null };

/**
 * The tick box at checkout. It names the house rules only when there are
 * some (the slot's, else the venue's): a box can't ask to accept rules the
 * checkout never showed.
 */
export function slotPolicyAcceptLabel(hasHouseRules: boolean): string {
  return hasHouseRules ? "I accept the refund policy and the house rules" : "I accept the refund policy";
}

/** Beside Pay while the box is not ticked. */
export function slotPayBlockedLine(hasHouseRules: boolean): string {
  return `Tick the box above to accept the refund policy${hasHouseRules ? " and the house rules" : ""}. Then you can pay.`;
}

/** What the server answers when a slot is paid for without the tick. */
export const SLOT_POLICY_REQUIRED_MESSAGE = "Please tick the box to accept the refund policy before you pay.";

/** Said when the date of a slot was cancelled by the venue. */
export const SLOT_DATE_CANCELLED_MESSAGE = "The venue cancelled this date, so it can't be booked. Pick another date.";

/** Said when the venue no longer offers a time (moved out of its date, slot taken down, day closed). */
export const SLOT_TIME_GONE_MESSAGE = "The venue no longer offers this time.";

/** A stored policy as one of the two. Anything else is non-refundable, the column's default. */
export function slotRefundPolicyOf(value: unknown): SlotRefundPolicy {
  return value === "flexible" ? "flexible" : "non_refundable";
}

/** Hours before the start a flexible slot can still be cancelled with a refund. Null when not set. */
export function slotRefundHoursOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const hours = Math.floor(Number(value));
  return Number.isFinite(hours) && hours >= 0 ? Math.min(hours, 24 * 365) : null;
}

/** The policy of a slot as a booking keeps it. */
export function slotPolicySnapshot(slot: { refundPolicy?: unknown; refundHours?: unknown } | null | undefined): SlotPolicySnapshot {
  const refundPolicy = slotRefundPolicyOf(slot?.refundPolicy);
  return { refundPolicy, refundHours: refundPolicy === "flexible" ? slotRefundHoursOf(slot?.refundHours) : null };
}

/**
 * Until when a participant gets their money back by cancelling. Null when
 * never (non-refundable) or when the start is unknown. A flexible slot with
 * no hours set refunds until the start.
 */
export function slotRefundDeadline(snapshot: SlotPolicySnapshot, startsAt: Date | null | undefined): Date | null {
  if (snapshot.refundPolicy !== "flexible" || !startsAt || !Number.isFinite(startsAt.getTime())) return null;
  return new Date(startsAt.getTime() - (snapshot.refundHours ?? 0) * 60 * 60 * 1000);
}

/** Does cancelling now give the money back? Only on a flexible slot, up to its deadline. */
export function slotRefundAllowed(snapshot: SlotPolicySnapshot, startsAt: Date | null | undefined, now: Date = new Date()): boolean {
  const deadline = slotRefundDeadline(snapshot, startsAt);
  return !!deadline && now.getTime() <= deadline.getTime();
}

/** "Thu 24 Dec, 18:00", in the slot's city. */
function formatMoment(moment: Date, timeZone: string): string {
  return formatInZone(moment, timeZone, { year: false });
}

/** What a non-refundable slot says, wherever the policy is shown. */
export const NON_REFUNDABLE_TEXT = "Non-refundable: no refund if you cancel or don't show up.";

/** Said after the free cancellation time of a flexible slot. */
const AFTER_FREE_CANCELLATION = "After that, no refund, also if you don't show up.";

/**
 * The policy in plain words: the one sentence the slot page, the checkout,
 * the cancellation and the booking emails all say (each place puts its own
 * layout around it). With a start, the last moment of free cancellation in
 * the slot's city; without one (a day with several times), the hours. Once
 * that moment has passed (booked late, or read later), it says there is no
 * refund any more, never a free cancellation that can't be had.
 */
export function slotPolicyText(
  snapshot: SlotPolicySnapshot,
  startsAt: Date | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
  now: Date = new Date(),
): string {
  if (snapshot.refundPolicy !== "flexible") return NON_REFUNDABLE_TEXT;
  const deadline = slotRefundDeadline(snapshot, startsAt);
  if (!deadline) {
    const hours = snapshot.refundHours ?? 0;
    const until = hours > 0 ? `${hours} ${hours === 1 ? "hour" : "hours"} before the start` : "the start";
    return `Flexible: free cancellation until ${until}. ${AFTER_FREE_CANCELLATION}`;
  }
  if (!slotRefundAllowed(snapshot, startsAt, now)) {
    return `Free cancellation ended ${formatMoment(deadline, timeZone)}: no refund any more if you cancel or don't show up.`;
  }
  return `Flexible: free cancellation until ${formatMoment(deadline, timeZone)}. ${AFTER_FREE_CANCELLATION}`;
}

/** The house rules that apply: the slot's own, else the venue's. Null when neither has any. */
export function slotHouseRules(
  slot: { houseRules?: string | null } | null | undefined,
  venue: { houseRules?: string | null } | null | undefined,
): string | null {
  const own = String(slot?.houseRules ?? "").trim();
  if (own) return own;
  const venues = String(venue?.houseRules ?? "").trim();
  return venues || null;
}

// ── The policy on the PaymentIntent ─────────────────────────────────────────

/**
 * Stamped on the PaymentIntent when the participant ticked the box, so a
 * booking rebuilt from the payment alone (a redirect that never came back,
 * the reconciler) keeps the policy they accepted.
 */
export function slotPolicyMetadata(snapshot: SlotPolicySnapshot, acceptedAt: Date): Record<string, string> {
  return {
    slotRefundPolicy: snapshot.refundPolicy,
    slotRefundHours: snapshot.refundHours === null ? "" : String(snapshot.refundHours),
    slotPolicyAcceptedAt: acceptedAt.toISOString(),
  };
}

/** The policy a PaymentIntent was paid under, or null when it carries none. */
export function slotPolicyFromMetadata(
  metadata: Record<string, string> | null | undefined,
): (SlotPolicySnapshot & { acceptedAt: Date }) | null {
  const stamp = metadata?.slotPolicyAcceptedAt;
  if (!stamp) return null;
  const acceptedAt = new Date(stamp);
  if (!Number.isFinite(acceptedAt.getTime())) return null;
  const refundPolicy = slotRefundPolicyOf(metadata?.slotRefundPolicy);
  return {
    refundPolicy,
    refundHours: refundPolicy === "flexible" ? slotRefundHoursOf(metadata?.slotRefundHours) : null,
    acceptedAt,
  };
}

// ── The checkout hooks (used through slotEvents in server/routes.ts) ───────

type SlotLike = { refundPolicy?: unknown; refundHours?: unknown } | null | undefined;
type FoundSlot = { slot: SlotLike } | null | undefined;

/** True when the request ticked the box. Only a real `true` counts. */
export function acceptedSlotPolicy(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as Record<string, unknown>).acceptSlotPolicy === true;
}

/**
 * Why a payment for a slot time may not be set up, or null. Asked before any
 * PaymentIntent exists: the box must be ticked, and a date the venue
 * cancelled can't be paid for.
 */
export function slotCheckoutRefusal(
  found: FoundSlot,
  experience: { status?: string | null } | null | undefined,
  body: unknown,
): { status: number; message: string; code: string } | null {
  if (!found) return null;
  if (experience?.status === "cancelled") return { status: 409, message: SLOT_DATE_CANCELLED_MESSAGE, code: "slot_date_cancelled" };
  if (!acceptedSlotPolicy(body)) return { status: 400, message: SLOT_POLICY_REQUIRED_MESSAGE, code: "slot_policy_required" };
  return null;
}

/** The metadata a slot time's PaymentIntent carries: the slot's policy, accepted now. */
export function slotCheckoutMetadata(found: FoundSlot, now: Date = new Date()): Record<string, string> {
  if (!found) return {};
  return slotPolicyMetadata(slotPolicySnapshot(found.slot), now);
}

export type SlotBookingPolicy =
  | { ok: true; fields: { refundPolicy: SlotRefundPolicy; refundHours: number | null; policyAcceptedAt: Date | null } }
  | { ok: false; status: number; message: string; code: string };

/**
 * The policy written on a new booking of a slot time.
 *
 *   - Paid through a PaymentIntent stamped at checkout: what that says.
 *   - No stamp, but the participant ticked the box in this request (a free
 *     pay-what-you-want booking): the slot's policy now.
 *   - No stamp and no tick, but a payment exists: the money is taken or on
 *     its way, so the booking is never refused; it gets the slot's policy and
 *     no acceptance time (a checkout opened before this change).
 *   - Nothing at all: refused, as at checkout.
 */
export function slotBookingPolicy(
  found: FoundSlot,
  options: { intentMetadata?: Record<string, string> | null; accepted: boolean; hasPayment: boolean; now?: Date },
): SlotBookingPolicy {
  const now = options.now ?? new Date();
  const stamped = slotPolicyFromMetadata(options.intentMetadata);
  if (stamped) {
    return { ok: true, fields: { refundPolicy: stamped.refundPolicy, refundHours: stamped.refundHours, policyAcceptedAt: stamped.acceptedAt } };
  }
  const snapshot = slotPolicySnapshot(found?.slot);
  if (options.accepted) return { ok: true, fields: { ...snapshot, policyAcceptedAt: now } };
  if (options.hasPayment) return { ok: true, fields: { ...snapshot, policyAcceptedAt: null } };
  return { ok: false, status: 400, message: SLOT_POLICY_REQUIRED_MESSAGE, code: "slot_policy_required" };
}
