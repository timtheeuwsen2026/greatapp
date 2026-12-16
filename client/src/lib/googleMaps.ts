import type { FoundPlace } from "@/lib/placeSearch";

/**
 * Google Maps for the place finder and the address field (Tim, 15 Dec: the
 * idea builder's Where uses the same Google map and search as the event
 * builder).
 *
 * The browser key comes from the build (VITE_GOOGLE_MAPS_API_KEY) or, when
 * the build has none, from GET /api/public/maps-config, so a key set on
 * Railway works without a rebuild. No key, a blocked script or a refused key
 * all give the same answer: null, and the caller stays on OpenStreetMap.
 *
 * Google needs these APIs on the key: Maps JavaScript API and Places API
 * (New) for the map and the suggestions, Geocoding API for the name under a
 * dropped pin. The Places API (Legacy) is used only when the new one is not
 * there.
 */

const BUILT_KEY = String((import.meta as any).env?.VITE_GOOGLE_MAPS_API_KEY ?? "").trim() || null;

let keyRequest: Promise<string | null> | null = null;

/** The Google Maps browser key, or null when this site has none. */
export function googleMapsKey(): Promise<string | null> {
  if (BUILT_KEY) return Promise.resolve(BUILT_KEY);
  if (typeof window === "undefined" || typeof fetch !== "function") return Promise.resolve(null);
  if (keyRequest) return keyRequest;
  keyRequest = fetch("/api/public/maps-config", { headers: { Accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      const key = typeof body?.googleMapsKey === "string" ? body.googleMapsKey.trim() : "";
      return key || null;
    })
    .catch(() => {
      // Offline for a moment: ask again next time rather than for the whole visit.
      keyRequest = null;
      return null;
    });
  return keyRequest;
}

let loader: Promise<any | null> | null = null;
let refused = false;
const refusedListeners = new Set<() => void>();

/** True once Google refused the key on this page (wrong referrer, API off, billing). */
export function googleRefused(): boolean {
  return refused;
}

/** Called once if Google refuses the key after the map or the search started. */
export function onGoogleRefused(listener: () => void): () => void {
  refusedListeners.add(listener);
  return () => refusedListeners.delete(listener);
}

let watching = false;
/**
 * Google calls window.gm_authFailure when it refuses the key (wrong referrer,
 * an API not enabled, billing off), after the script has loaded. Its grey
 * "Oops" map is then replaced with ours, and search falls back to
 * OpenStreetMap.
 */
function watchForRefusal(w: any) {
  if (watching) return;
  watching = true;
  const earlier = w.gm_authFailure;
  w.gm_authFailure = () => {
    refused = true;
    refusedListeners.forEach((listener) => listener());
    if (typeof earlier === "function") earlier();
  };
}

/** Loads the Maps JavaScript API with Places once per page. Null when it cannot. */
export function loadGoogleMaps(key: string): Promise<any | null> {
  if (typeof window === "undefined" || refused) return Promise.resolve(null);
  const w = window as any;
  watchForRefusal(w);
  if (w.google?.maps?.Map && w.google?.maps?.places) return Promise.resolve(w.google);
  if (loader) return loader;

  loader = new Promise<any | null>((resolve) => {
    let settled = false;
    const finish = (value: any | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (!value) loader = null;
      resolve(value);
    };
    // A network that never answers must not leave the field waiting.
    const timer = window.setTimeout(() => finish(null), 15000);

    w.__greatGoogleMapsReady = () => finish(w.google?.maps?.Map ? w.google : null);
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=places&loading=async&callback=__greatGoogleMapsReady`;
    script.async = true;
    script.onerror = () => {
      script.remove();
      finish(null);
    };
    document.head.appendChild(script);
  });
  return loader;
}

/** Google when this site has a working key, else null (OpenStreetMap). */
export async function googleIfAvailable(): Promise<any | null> {
  if (refused) return null;
  const key = await googleMapsKey();
  if (!key) return null;
  return loadGoogleMaps(key);
}

/** One row of the suggestion list, from either search. */
export type PlaceSuggestion = {
  id: string;
  /** "Honest Greens" */
  name: string;
  /** "Rambla de Catalunya, 3, Barcelona, Spain" */
  detail: string;
  /** The whole line, as an address field stores it. */
  description: string;
  /** Known at once (OpenStreetMap), or fetched when picked (Google). */
  place?: FoundPlace;
  resolve?: () => Promise<FoundPlace | null>;
};

const join = (...parts: Array<string | null | undefined>) =>
  Array.from(new Set(parts.map((part) => String(part ?? "").trim()).filter(Boolean))).join(", ");

type Component = { types?: string[]; longText?: string; long_name?: string };

function cityFrom(components: Component[] | undefined | null): string | null {
  const list = Array.isArray(components) ? components : [];
  for (const type of ["locality", "postal_town", "administrative_area_level_3", "administrative_area_level_2"]) {
    const found = list.find((component) => component.types?.includes(type));
    const text = found?.longText ?? found?.long_name;
    if (text) return text;
  }
  return null;
}

function toFound(name: string, detail: string, components: Component[] | null | undefined, lat: number, lng: number): FoundPlace | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const city = cityFrom(components);
  const placeName = name || detail.split(",")[0] || city || "Pinned place";
  return { name: placeName, detail, label: join(placeName, city), city, lat, lng };
}

const coordinate = (value: any): number => (typeof value === "function" ? Number(value()) : Number(value));

/** Places matching the words, nearest to `near` first. Throws when Google says no. */
export async function googleSuggest(
  google: any,
  words: string,
  options: { near?: { lat: number; lng: number }; country?: string; session?: any } = {},
): Promise<PlaceSuggestion[]> {
  const places = google?.maps?.places;
  if (!places) throw new Error("Google Places is not loaded");
  const { near, country, session } = options;

  // Places API (New).
  if (places.AutocompleteSuggestion?.fetchAutocompleteSuggestions) {
    const request: any = { input: words };
    if (session) request.sessionToken = session;
    if (near) request.locationBias = { center: { lat: near.lat, lng: near.lng }, radius: 50000 };
    if (country) request.includedRegionCodes = [country];
    const answer = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
    return (answer?.suggestions ?? [])
      .map((suggestion: any) => suggestion?.placePrediction)
      .filter(Boolean)
      .slice(0, 6)
      .map((prediction: any): PlaceSuggestion => {
        const description = prediction.text?.text ?? "";
        const name = prediction.mainText?.text ?? description.split(",")[0] ?? "";
        const detail = prediction.secondaryText?.text ?? "";
        return {
          id: prediction.placeId,
          name,
          detail,
          description: description || join(name, detail),
          resolve: async () => {
            const place = prediction.toPlace();
            await place.fetchFields({ fields: ["displayName", "formattedAddress", "location", "addressComponents"] });
            return toFound(
              place.displayName || name,
              detail || place.formattedAddress || "",
              place.addressComponents,
              coordinate(place.location?.lat),
              coordinate(place.location?.lng),
            );
          },
        };
      });
  }

  // Places API (Legacy), for a key whose project still has only that one.
  if (places.AutocompleteService) {
    const service = new places.AutocompleteService();
    const request: any = { input: words };
    if (session) request.sessionToken = session;
    if (near) request.locationBias = { center: { lat: near.lat, lng: near.lng }, radius: 50000 };
    if (country) request.componentRestrictions = { country };
    const predictions: any[] = await new Promise((resolve, reject) => {
      service.getPlacePredictions(request, (result: any[] | null, status: string) => {
        if (status === "OK" || status === "ZERO_RESULTS") resolve(result ?? []);
        else reject(new Error(`Google Places: ${status}`));
      });
    });
    return predictions.slice(0, 6).map((prediction: any): PlaceSuggestion => {
      const name = prediction.structured_formatting?.main_text ?? String(prediction.description ?? "").split(",")[0];
      const detail = prediction.structured_formatting?.secondary_text ?? "";
      return {
        id: prediction.place_id,
        name,
        detail,
        description: prediction.description ?? join(name, detail),
        resolve: () =>
          new Promise((resolve, reject) => {
            const service = new places.PlacesService(document.createElement("div"));
            service.getDetails(
              { placeId: prediction.place_id, fields: ["name", "formatted_address", "geometry", "address_components"], sessionToken: session },
              (place: any, status: string) => {
                if (status !== "OK" || !place) return reject(new Error(`Google Places: ${status}`));
                resolve(toFound(
                  place.name || name,
                  detail || place.formatted_address || "",
                  place.address_components,
                  coordinate(place.geometry?.location?.lat),
                  coordinate(place.geometry?.location?.lng),
                ));
              },
            );
          }),
      };
    });
  }

  throw new Error("Google Places is not available");
}

/** A new search session: the typing and the pick are billed as one. */
export function newGoogleSession(google: any): any {
  const Token = google?.maps?.places?.AutocompleteSessionToken;
  return Token ? new Token() : undefined;
}

/** The place at a pin, from Google. Throws when Google says no. */
export async function googleReverse(google: any, lat: number, lng: number): Promise<FoundPlace | null> {
  const Geocoder = google?.maps?.Geocoder;
  if (!Geocoder) throw new Error("Google Geocoder is not loaded");
  const answer = await new Geocoder().geocode({ location: { lat, lng } });
  const first = answer?.results?.[0];
  if (!first) return null;
  const address = String(first.formatted_address ?? "");
  return toFound(address.split(",")[0] ?? "", address, first.address_components, lat, lng);
}

export type PinMapOptions = {
  centre: [number, number];
  zoom: number;
  /** A tap on the map, or the pin dragged and let go. */
  onPick: (lat: number, lng: number) => void;
};

/** What the place finder needs from a map, Google or Leaflet. */
export type PinMap = {
  setPin: (lat: number, lng: number) => void;
  /** Takes the pin off the map, when the place has no pin any more. */
  clearPin: () => void;
  centreOn: (lat: number, lng: number) => void;
  /** After the map box was hidden and shown again. */
  refresh: () => void;
  remove: () => void;
};

/** A Google map with one draggable pin. */
export function createGooglePinMap(google: any, box: HTMLElement, options: PinMapOptions): PinMap {
  const maps = google.maps;
  const map = new maps.Map(box, {
    center: { lat: options.centre[0], lng: options.centre[1] },
    zoom: options.zoom,
    // Light on a phone: no Street View, map type or full-screen buttons, and
    // shops on the map do not open their own cards over the pin.
    disableDefaultUI: true,
    zoomControl: true,
    clickableIcons: false,
    keyboardShortcuts: false,
    gestureHandling: "greedy",
  });
  let marker: any = null;
  const point = (event: any): [number, number] | null => {
    const latLng = event?.latLng;
    if (!latLng) return null;
    return [coordinate(latLng.lat), coordinate(latLng.lng)];
  };
  map.addListener("click", (event: any) => {
    const at = point(event);
    if (at) options.onPick(at[0], at[1]);
  });
  return {
    setPin(lat, lng) {
      if (!marker) {
        marker = new maps.Marker({ position: { lat, lng }, map, draggable: true });
        marker.addListener("dragend", (event: any) => {
          const at = point(event);
          if (at) options.onPick(at[0], at[1]);
        });
      } else {
        marker.setPosition({ lat, lng });
      }
    },
    clearPin() {
      marker?.setMap(null);
      marker = null;
    },
    centreOn(lat, lng) {
      map.setCenter({ lat, lng });
      if ((map.getZoom() ?? 0) < 15) map.setZoom(15);
    },
    refresh() {
      maps.event?.trigger?.(map, "resize");
    },
    remove() {
      marker?.setMap(null);
      marker = null;
      maps.event?.clearInstanceListeners?.(map);
      // A Google map cannot be destroyed; emptying its box lets it go, and
      // leaves the box clean for an OpenStreetMap one.
      box.replaceChildren();
    },
  };
}
