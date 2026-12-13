import { useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";

/**
 * Collab and Book on a profile both start a conversation in a deal room, the
 * place every negotiation on the platform already happens. Nothing is booked
 * or charged by these buttons; the venue, community or brand answers there.
 */

export type DealRoomRequest = {
  /** open_event for a venue or community, promotion_deal for a brand. */
  subjectType: "open_event" | "promotion_deal";
  subjectId: string;
  counterpartId: string;
  title: string;
  venueId?: string | null;
  /** Posted into the room every time, so a second request is not lost. */
  message?: string;
};

export function loginHref(): string {
  return `/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
}

export function useOpenDealRoom() {
  const { user, isAuthenticated } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [pending, setPending] = useState(false);

  const open = async (request: DealRoomRequest): Promise<boolean> => {
    if (!isAuthenticated) {
      navigate(loginHref());
      return false;
    }
    if (user?.id && user.id === request.counterpartId) {
      toast({ title: "This is your own page", description: "People who want to work with you start here." });
      return false;
    }
    setPending(true);
    try {
      const res = await apiRequest("POST", "/api/deal-rooms", {
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        counterpartId: request.counterpartId,
        title: request.title,
        venueId: request.venueId ?? null,
      });
      const room = await res.json();
      if (request.message) {
        await apiRequest("POST", `/api/deal-rooms/${room.id}/messages`, { body: request.message });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/deal-rooms"] });
      navigate(`/deal-rooms/${room.id}`);
      return true;
    } catch (error) {
      toast({ title: "Could not send that", description: readableError(error, "Please try again."), variant: "destructive" });
      return false;
    } finally {
      setPending(false);
    }
  };

  return { open, pending };
}
