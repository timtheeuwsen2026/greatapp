import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { isBookingStanding, isUncountedTestBooking } from "@shared/participantStatus";

/**
 * The signed-in person's bookings, read once and shared by every screen that
 * needs to know "did I book this?" (Tim, 2 and 5 Dec): the event page, Plan,
 * the cards on Home and Events. Same endpoint and cache as My bookings.
 */
export type MyBooking = {
  id: string;
  experienceId: string;
  status: string;
  cancelledAt?: string | null;
  /** This person's own booking was made by a test account and is not counted. */
  testPayment?: boolean | null;
  experience?: any;
  [key: string]: any;
};

export function useMyBookings() {
  const { isAuthenticated } = useAuth();
  const query = useQuery<MyBooking[]>({
    queryKey: ["/api/bookings/my-bookings"],
    enabled: isAuthenticated,
    staleTime: 30_000,
  });
  const bookings = Array.isArray(query.data) ? query.data : [];
  const standing = useMemo(() => bookings.filter((booking) => isBookingStanding(booking)), [bookings]);
  const goingIds = useMemo(() => new Set(standing.map((booking) => booking.experienceId)), [standing]);
  // Going, but on test bookings only, so the event's counts leave this person
  // out (Tim, 18 Dec). One real booking on the same event counts them in.
  const testOnlyIds = useMemo(() => {
    const ids = new Set(standing.filter(isUncountedTestBooking).map((booking) => booking.experienceId));
    for (const booking of standing) if (!isUncountedTestBooking(booking)) ids.delete(booking.experienceId);
    return ids;
  }, [standing]);
  return {
    bookings,
    isLoading: isAuthenticated && query.isLoading,
    /** The booking that still holds a place at this event, newest first. */
    bookingFor: (experienceId: string | null | undefined) =>
      experienceId ? standing.find((booking) => booking.experienceId === experienceId) ?? null : null,
    /** Events this person is going to: for the "Going" label on cards. */
    isGoing: (experienceId: string | null | undefined) => !!experienceId && goingIds.has(experienceId),
    /** Going, but not in the event's counts: every place held is a test booking (Tim, 18 Dec). */
    myBookingIsTest: (experienceId: string | null | undefined) => !!experienceId && testOnlyIds.has(experienceId),
  };
}
