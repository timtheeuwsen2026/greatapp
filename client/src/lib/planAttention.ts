import { isBookingStanding, participantStatus } from "@shared/participantStatus";

/**
 * "Needs your attention" at the top of Plan (Tim, 11 Dec; board PL1): what
 * is waiting for the person, from data the site already has. Most urgent
 * first:
 *
 * 1. A trip balance the saved card could not pay (the same link as the email).
 * 2. Invites from organisers to answer (Partner Home).
 * 3. Unread messages.
 * 4. Bookings whose group has not formed yet: ask a friend.
 * 5. Your own ideas that people said I'm in to.
 */
export type AttentionItem = {
  key: string;
  title: string;
  sub: string;
  action: string;
  href: string;
  /** A server link (payment), opened with a full page load. */
  external?: boolean;
};

type Booking = {
  id: string;
  status?: string | null;
  cancelledAt?: string | null;
  isDepositOnly?: boolean | null;
  depositAmount?: string | number | null;
  balanceAmount?: string | number | null;
  balancePaid?: boolean | null;
  balanceChargeStatus?: string | null;
  balanceLinkToken?: string | null;
  experience?: any;
};

type Idea = {
  id: string;
  title: string;
  mine?: boolean;
  joinCount?: number;
  dateOptions?: unknown[] | null;
  chosenOptionId?: string | null;
};

function money(value: number, currency?: string | null): string {
  const code = String(currency || "EUR").toUpperCase();
  const symbol = code === "EUR" ? "€" : code === "GBP" ? "£" : code === "USD" ? "$" : `${code} `;
  return `${symbol}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

function isCancelled(event: any): boolean {
  return event?.status === "cancelled" || event?.lifecycleStatus === "cancelled";
}

function isUpcoming(event: any, now: number): boolean {
  if (!event) return false;
  const end = event.endDate || event.startDate;
  if (!end) return true;
  return new Date(end).getTime() + 24 * 60 * 60 * 1000 >= now;
}

export function attentionItems(input: {
  bookings?: Booking[] | null;
  unreadMessages?: number | null;
  invitesToAnswer?: number | null;
  ideas?: Idea[] | null;
  now?: number;
}): AttentionItem[] {
  const now = input.now ?? Date.now();
  const items: AttentionItem[] = [];
  const bookings = (Array.isArray(input.bookings) ? input.bookings : [])
    .filter((booking) => isBookingStanding(booking) && booking.experience && !isCancelled(booking.experience));

  for (const booking of bookings) {
    const balance = Number(booking.balanceAmount ?? 0);
    if (
      booking.isDepositOnly && !booking.balancePaid && balance > 0
      && booking.balanceChargeStatus === "failed" && booking.balanceLinkToken
    ) {
      items.push({
        key: `balance-${booking.id}`,
        title: `Pay the rest for ${booking.experience.title}`,
        sub: `We couldn't charge your card · ${money(balance, booking.experience.currency)}`,
        action: "Pay",
        href: `/api/trip-balance/pay/${encodeURIComponent(booking.balanceLinkToken)}`,
        external: true,
      });
    }
  }

  const invites = Math.max(0, Math.floor(Number(input.invitesToAnswer) || 0));
  if (invites > 0) {
    items.push({
      key: "invites",
      title: invites === 1 ? "1 invite to answer" : `${invites} invites to answer`,
      sub: "Organisers asked you to join their event",
      action: "Reply",
      href: "/partner",
    });
  }

  const unread = Math.max(0, Math.floor(Number(input.unreadMessages) || 0));
  if (unread > 0) {
    items.push({
      key: "messages",
      title: unread === 1 ? "1 unread message" : `${unread > 99 ? "99+" : unread} unread messages`,
      sub: "In your chats",
      action: "Open",
      href: "/messages",
    });
  }

  for (const booking of bookings) {
    const event = booking.experience;
    if (!isUpcoming(event, now)) continue;
    if (participantStatus(booking, event, new Date(now)).tone !== "waiting") continue;
    const minimum = Number(event.minimumParticipants ?? event.mvgMin ?? 0);
    const count = Number(event.currentParticipants ?? event.participantCount ?? 0);
    const needed = minimum - count;
    if (needed <= 0) continue;
    items.push({
      key: `group-${booking.id}`,
      title: event.title,
      sub: `Needs ${needed} more ${needed === 1 ? "person" : "people"} · ${count} of ${minimum} in`,
      action: "Invite",
      href: `/e/${encodeURIComponent(event.slug || event.id)}`,
    });
  }

  for (const idea of Array.isArray(input.ideas) ? input.ideas : []) {
    const count = Math.max(0, Number(idea.joinCount) || 0);
    if (!idea.mine || count === 0) continue;
    const pickDate = (idea.dateOptions?.length ?? 0) > 1 && !idea.chosenOptionId;
    items.push({
      key: `idea-${idea.id}`,
      title: `Your idea · ${idea.title}`,
      sub: `${count} ${count === 1 ? "person is" : "people are"} in${pickDate ? " · pick a date" : ""}`,
      action: pickDate ? "Pick a date" : "Open",
      href: `/ideas/${encodeURIComponent(idea.id)}`,
    });
  }

  return items;
}
