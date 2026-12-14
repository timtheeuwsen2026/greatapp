/**
 * A place handed from "Places near you" (board ST4) to the idea flow, and a
 * place handed to venue onboarding so its owner can claim it later.
 *
 * Idea flow URL params (read them with `readPlaceFromSearch`):
 *   /create-experience?start=idea&place=<label>&placeCity=<city>&placeLat=<lat>&placeLng=<lng>[&venueId=<id>]
 *
 * Venue onboarding URL params (read by venue-profile-setup on a new listing):
 *   /venues/new?venueType=daytime&claimName=<name>&claimAddress=<address>&claimCity=<city>
 */

// The same address as IDEA_FLOW_HREF in pages/create-experience, kept here so
// the idea flow can import this file without a loop.
const IDEA_FLOW_HREF = "/create-experience?start=idea";

export type HandedPlace = {
  place: string;
  placeCity: string | null;
  placeLat: number | null;
  placeLng: number | null;
  /** A venue on Great, when the place is one. */
  venueId: string | null;
};

const num = (value: string | null): number | null => {
  if (value == null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function ideaFlowHrefWithPlace(input: {
  label: string;
  city?: string | null;
  lat?: number | null;
  lng?: number | null;
  venueId?: string | null;
}): string {
  const params = new URLSearchParams();
  params.set("place", input.label.slice(0, 200));
  if (input.city) params.set("placeCity", input.city);
  if (input.lat != null && Number.isFinite(input.lat)) params.set("placeLat", input.lat.toFixed(6));
  if (input.lng != null && Number.isFinite(input.lng)) params.set("placeLng", input.lng.toFixed(6));
  if (input.venueId) params.set("venueId", input.venueId);
  return `${IDEA_FLOW_HREF}&${params.toString()}`;
}

/** The place in the idea flow's URL, or null when none was handed over. */
export function readPlaceFromSearch(search: string): HandedPlace | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const place = (params.get("place") ?? "").trim().slice(0, 200);
  if (!place) return null;
  const lat = num(params.get("placeLat"));
  const lng = num(params.get("placeLng"));
  const valid = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  return {
    place,
    placeCity: (params.get("placeCity") ?? "").trim().slice(0, 80) || null,
    placeLat: valid ? lat : null,
    placeLng: valid ? lng : null,
    venueId: (params.get("venueId") ?? "").trim() || null,
  };
}

export function venueClaimHref(input: { name: string; address?: string | null; city?: string | null }): string {
  const params = new URLSearchParams({ venueType: "daytime", claimName: input.name.slice(0, 120) });
  if (input.address) params.set("claimAddress", input.address.slice(0, 200));
  if (input.city) params.set("claimCity", input.city.slice(0, 80));
  return `/venues/new?${params.toString()}`;
}

/** The claim prefill on venue onboarding; empty strings when not handed over. */
export function readVenueClaim(search: string): { name: string; address: string; city: string } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return {
    name: (params.get("claimName") ?? "").trim().slice(0, 120),
    address: (params.get("claimAddress") ?? "").trim().slice(0, 200),
    city: (params.get("claimCity") ?? "").trim().slice(0, 80),
  };
}

/**
 * A title handed to the idea builder in the address (?title=), from the Swipe
 * ask bar's "Start an idea with this" (Tim, 11 Dec). Empty when there is none.
 */
export function readIdeaTitleFromSearch(search: string, max = 120): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return (params.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * The one-line description handed to the idea builder (?about=), from a
 * starter idea's "Use this idea" on Match (Tim, 14 Dec). Empty when there is none.
 */
export function readIdeaAboutFromSearch(search: string, max = 280): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return (params.get("about") ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}
