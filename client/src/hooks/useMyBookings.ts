import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { isBookingStanding } from "@shared/participantStatus";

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
  return {
    bookings,
    isLoading: isAuthenticated && query.isLoading,
    /** The booking that still holds a place at this event, newest first. */
    bookingFor: (experienceId: string | null | undefined) =>
      experienceId ? standing.find((booking) => booking.experienceId === experienceId) ?? null : null,
    /** Events this person is going to: for the "Going" label on cards. */
    isGoing: (experienceId: string | null | undefined) => !!experienceId && goingIds.has(experienceId),
  };
}
