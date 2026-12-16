import { useEffect, useRef, useState } from "react";
import { MapPin, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { normalizeCityName } from "@shared/cities";
import { searchPlaces, reversePlace, type FoundPlace } from "@/lib/placeSearch";
import {
  createGooglePinMap,
  googleIfAvailable,
  googleRefused,
  googleReverse,
  googleSuggest,
  newGoogleSession,
  onGoogleRefused,
  type PinMap,
  type PinMapOptions,
  type PlaceSuggestion,
} from "@/lib/googleMaps";

/** The credit OpenStreetMap asks for, next to the search and the map (Tim, 29 Nov). */
const OSM_CREDIT = "© OpenStreetMap contributors";

/**
 * "Where is it?" (Tim, 27 Nov, point 1; boards U5b and build page 7): search
 * any place, or drop a pin on the map. The city comes from the place, so it
 * is never asked a second time. The idea builder and the event builder both
 * use this one finder, so they behave the same (Tim, 15 Dec).
 *
 *  - With a Google Maps key (the build's VITE_GOOGLE_MAPS_API_KEY, or
 *    GOOGLE_MAPS_BROWSER_KEY on the server, read at runtime): Google Places
 *    suggestions and a Google map. See client/src/lib/googleMaps.ts.
 *  - Without one, or when Google refuses the key: Leaflet with OpenStreetMap
 *    tiles (the credit line is required), and Geoapify or Photon for the
 *    search. See client/src/lib/placeSearch.ts.
 *
 * In both, the suggestions sit above the map, and a picked place puts a pin
 * on the map and centres it there (Tim, 15 Dec: "the search suggestion is
 * hidden behind the map and no pin appears").
 */
export type PlaceValue = {
  /** What people read: "Bogatell Beach, Barcelona". */
  label: string;
  city: string | null;
  lat: number | null;
  lng: number | null;
};

const LEAFLET_VERSION = "1.9.4";
const LEAFLET_BASE = `https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist`;
const CITY_CENTRES: Record<string, [number, number]> = {
  Barcelona: [41.3874, 2.1686],
  Amsterdam: [52.3676, 4.9041],
};

let leafletPromise: Promise<any> | null = null;
/**
 * Loads Leaflet once, from the CDN, and resolves when both its script and its
 * stylesheet are in. The pin's image path is set by hand: Leaflet otherwise
 * guesses it from the stylesheet, and a guess made before the stylesheet
 * arrives is ".../distmarker-icon.png", kept for the whole visit, which is a
 * broken image and no visible pin (Tim, 15 Dec).
 */
export function loadLeaflet(): Promise<any> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  const ready = (L: any) => {
    if (L?.Icon?.Default) L.Icon.Default.imagePath = `${LEAFLET_BASE}/images/`;
    return L;
  };
  if ((window as any).L && document.querySelector('link[data-leaflet="css"]')) {
    return Promise.resolve(ready((window as any).L));
  }
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${LEAFLET_BASE}/leaflet.css`;
    css.setAttribute("data-leaflet", "css");
    const cssReady = new Promise<void>((done) => {
      css.onload = () => done();
      // Without the stylesheet the map is untidy but still works.
      css.onerror = () => done();
      window.setTimeout(done, 10000);
    });
    document.head.appendChild(css);

    const scriptReady = new Promise<any>((done, fail) => {
      if ((window as any).L) return done((window as any).L);
      const script = document.createElement("script");
      script.src = `${LEAFLET_BASE}/leaflet.js`;
      script.async = true;
      script.onload = () => done((window as any).L);
      script.onerror = () => {
        script.remove();
        fail(new Error("The map could not load"));
      };
      document.head.appendChild(script);
    });

    Promise.all([scriptReady, cssReady]).then(
      ([L]) => resolve(ready(L)),
      (error) => {
        leafletPromise = null;
        css.remove();
        reject(error);
      },
    );
  });
  return leafletPromise;
}

/** A Leaflet map with one draggable pin. */
function createLeafletPinMap(L: any, box: HTMLElement, options: PinMapOptions): PinMap {
  const map = L.map(box).setView(options.centre, options.zoom);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: OSM_CREDIT,
  }).addTo(map);
  map.on("click", (event: any) => options.onPick(event.latlng.lat, event.latlng.lng));
  let marker: any = null;
  return {
    setPin(lat, lng) {
      if (!marker) {
        marker = L.marker([lat, lng], { draggable: true }).addTo(map);
        marker.on("dragend", () => {
          const point = marker.getLatLng();
          options.onPick(point.lat, point.lng);
        });
      } else {
        marker.setLatLng([lat, lng]);
      }
    },
    clearPin() {
      marker?.remove();
      marker = null;
    },
    centreOn(lat, lng) {
      map.setView([lat, lng], Math.max(map.getZoom(), 15));
    },
    refresh() {
      map.invalidateSize();
    },
    remove() {
      map.remove();
      marker = null;
    },
  };
}

type Engine = "google" | "osm";

/** Google when the site has a working key, else OpenStreetMap. */
async function pickEngine(): Promise<{ engine: Engine; google: any | null }> {
  const google = await googleIfAvailable().catch(() => null);
  return google ? { engine: "google", google } : { engine: "osm", google: null };
}

function placeToValue(place: FoundPlace): PlaceValue {
  return {
    label: place.label,
    city: normalizeCityName(place.city) ?? null,
    lat: place.lat,
    lng: place.lng,
  };
}

function fromOsm(place: FoundPlace, index: number): PlaceSuggestion {
  return {
    id: `${place.lat},${place.lng},${index}`,
    name: place.name,
    detail: place.detail,
    description: place.label,
    place,
  };
}

export default function PlaceFinder({
  value,
  onChange,
  cityHint,
  placeholder = "Search a place, a park, an address",
  testIdPrefix = "place",
  showMapInitially = false,
}: {
  value: PlaceValue | null;
  onChange: (next: PlaceValue | null) => void;
  /** Search near this city first. */
  cityHint?: string | null;
  placeholder?: string;
  testIdPrefix?: string;
  showMapInitially?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [showMap, setShowMap] = useState(showMapInitially);
  const [mapError, setMapError] = useState<string | null>(null);
  // Which search and map are in use: known after the first search or map.
  const [engine, setEngine] = useState<Engine | null>(null);
  const [mapReady, setMapReady] = useState(0);
  const mapBox = useRef<HTMLDivElement>(null);
  const pinMap = useRef<{ engine: Engine; map: PinMap } | null>(null);
  const session = useRef<any>(undefined);
  const mounted = useRef(true);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const valueRef = useRef(value);
  valueRef.current = value;
  const cityHintRef = useRef(cityHint);
  cityHintRef.current = cityHint;

  const centre = (): [number, number] => {
    const current = valueRef.current;
    if (current?.lat != null && current?.lng != null) return [current.lat, current.lng];
    return CITY_CENTRES[normalizeCityName(cityHintRef.current) ?? ""] ?? CITY_CENTRES.Barcelona;
  };

  useEffect(() => {
    mounted.current = true;
    // Google refused the key after it loaded: carry on with OpenStreetMap.
    const stop = onGoogleRefused(() => {
      if (!mounted.current) return;
      pinMap.current?.map.remove();
      pinMap.current = null;
      setEngine("osm");
    });
    return () => {
      mounted.current = false;
      stop();
      pinMap.current?.map.remove();
      pinMap.current = null;
    };
  }, []);

  // Search as you type, a little after the last key.
  useEffect(() => {
    const words = query.trim();
    if (words.length < 3) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setFailed(false);
      try {
        const [lat, lng] = centre();
        const picked = await pickEngine();
        if (cancelled) return;
        setEngine(picked.engine);
        let found: PlaceSuggestion[] | null = null;
        if (picked.google) {
          try {
            session.current ??= newGoogleSession(picked.google);
            found = await googleSuggest(picked.google, words, { near: { lat, lng }, session: session.current });
          } catch (error) {
            // Places not enabled on the key, or over quota: OpenStreetMap still answers.
            console.warn("Google place search failed, using OpenStreetMap:", error);
            found = null;
          }
        }
        if (!found) found = (await searchPlaces(words, { lat, lng })).map(fromOsm);
        if (!cancelled) setResults(found);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const pinAt = async (lat: number, lng: number) => {
    pinMap.current?.map.setPin(lat, lng);
    const plain = { label: `Pin at ${lat.toFixed(5)}, ${lng.toFixed(5)}`, city: normalizeCityName(cityHintRef.current) ?? null, lat, lng };
    let found: FoundPlace | null = null;
    try {
      const google = pinMap.current?.engine === "google" ? (window as any).google : null;
      if (google && !googleRefused()) {
        try {
          found = await googleReverse(google, lat, lng);
        } catch {
          found = await reversePlace(lat, lng);
        }
      } else {
        found = await reversePlace(lat, lng);
      }
    } catch {
      found = null;
    }
    if (!mounted.current) return;
    onChangeRef.current(found ? { ...placeToValue(found), lat, lng } : plain);
  };

  // The map, once it is opened. Hiding it keeps it, so opening it again does
  // not build (and download) a second one.
  useEffect(() => {
    if (!showMap) return;
    if (pinMap.current) {
      pinMap.current.map.refresh();
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const picked = engine === "osm" || googleRefused() ? { engine: "osm" as Engine, google: null } : await pickEngine();
        if (cancelled || !mapBox.current || pinMap.current) return;
        const current = valueRef.current;
        const hasPin = current?.lat != null && current?.lng != null;
        const options: PinMapOptions = {
          centre: centre(),
          zoom: hasPin ? 16 : 13,
          onPick: (lat, lng) => void pinAt(lat, lng),
        };
        let map: PinMap;
        if (picked.google) {
          map = createGooglePinMap(picked.google, mapBox.current, options);
        } else {
          const L = await loadLeaflet();
          if (cancelled || !mapBox.current || pinMap.current) return;
          map = createLeafletPinMap(L, mapBox.current, options);
        }
        pinMap.current = { engine: picked.engine, map };
        setEngine(picked.engine);
        if (hasPin) map.setPin(current!.lat!, current!.lng!);
        setMapReady((count) => count + 1);
      } catch (error: any) {
        if (!cancelled) setMapError(error?.message || "The map could not load");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMap, engine === "osm"]);

  // A place picked from the list moves the pin and centres the map on it.
  useEffect(() => {
    const map = pinMap.current?.map;
    if (!map) return;
    // Cleared, or "as written": no coordinates, so no pin either.
    if (value?.lat == null || value?.lng == null) {
      map.clearPin();
      return;
    }
    map.setPin(value.lat, value.lng);
    map.centreOn(value.lat, value.lng);
  }, [value?.lat, value?.lng, mapReady]);

  const takeTyped = () => {
    const label = query.trim();
    if (!label) return;
    onChange({ label, city: normalizeCityName(cityHint) ?? null, lat: null, lng: null });
    setQuery("");
    setResults([]);
  };

  const pick = async (suggestion: PlaceSuggestion) => {
    if (picking) return;
    let place = suggestion.place ?? null;
    if (!place && suggestion.resolve) {
      setPicking(true);
      try {
        place = await suggestion.resolve();
      } catch (error) {
        console.warn("Could not open the picked place:", error);
        place = null;
      } finally {
        if (mounted.current) setPicking(false);
      }
      // The pick ends Google's search session; the next search starts a new one.
      session.current = undefined;
    }
    if (!mounted.current) return;
    onChange(place
      ? placeToValue(place)
      // Google found it but would not say where: keep the words, without a pin.
      : { label: suggestion.description || suggestion.name, city: normalizeCityName(cityHint) ?? null, lat: null, lng: null });
    setQuery("");
    setResults([]);
    // The pin is the answer to "where": show it.
    if (place) setShowMap(true);
  };

  const credit = engine === "google" ? "powered by Google" : engine === "osm" ? `Search: ${OSM_CREDIT}` : null;

  return (
    <div className="space-y-2" data-testid={`${testIdPrefix}-finder`}>
      {value?.label ? (
        <div className="flex items-start justify-between gap-2 rounded-xl border bg-white px-3 py-2.5 dark:bg-gray-900" data-testid={`${testIdPrefix}-chosen`}>
          <div className="flex min-w-0 items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate font-medium text-gray-900 dark:text-white">{value.label}</p>
              {value.city && <p className="text-xs text-gray-500">City: {value.city}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onChange(null)}
            className="rounded p-1 text-gray-400 hover:text-gray-700"
            aria-label="Clear the place"
            data-testid={`${testIdPrefix}-clear`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        // Above the map: Leaflet's layers go up to z-index 1000 and Google's
        // are high too, so the list and the map each get their own layer.
        <div className="relative z-20">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter (the keyboard's Search key) picks the first place. It
              // never sends the whole form on to the next screen.
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (results[0]) void pick(results[0]);
            }}
            placeholder={placeholder}
            className="h-12 rounded-xl pl-9 text-base"
            aria-label="Search a place"
            autoComplete="off"
            enterKeyHint="search"
            data-testid={`${testIdPrefix}-search`}
          />
          {query.trim().length >= 2 && (
            <ul className="absolute z-50 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border bg-white shadow-lg dark:bg-gray-900" role="listbox" data-testid={`${testIdPrefix}-results`}>
              {(searching || picking) && results.length === 0 && <li className="px-3 py-2 text-sm text-gray-500">Searching…</li>}
              {failed && <li className="px-3 py-2 text-sm text-gray-500">Search is not available right now. Use what you typed, or drop a pin on the map.</li>}
              {results.map((place, index) => (
                <li key={place.id}>
                  <button
                    type="button"
                    onClick={() => void pick(place)}
                    disabled={picking}
                    className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-gray-50 disabled:opacity-60 dark:hover:bg-gray-800"
                    data-testid={`${testIdPrefix}-result-${index}`}
                  >
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-gray-900 dark:text-white">{place.name}</span>
                      <span className="block truncate text-xs text-gray-500">{place.detail}</span>
                    </span>
                  </button>
                </li>
              ))}
              {/* What was typed, as it is: "Online", a place the map does not
                  know, or when the search is down. No pin, no city from the map. */}
              <li className="border-t">
                <button
                  type="button"
                  onClick={takeTyped}
                  onMouseDown={(event) => event.preventDefault()}
                  className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-800"
                  data-testid={`${testIdPrefix}-use-typed`}
                >
                  Use “{query.trim()}” as written
                </button>
              </li>
              {credit && (
                <li className="px-3 pb-2 pt-1 text-[11px] text-gray-400" data-testid={`${testIdPrefix}-search-credit`}>
                  {credit}
                </li>
              )}
            </ul>
          )}
        </div>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-0 text-sm text-primary hover:bg-transparent hover:underline"
        onClick={() => setShowMap((open) => !open)}
        data-testid={`${testIdPrefix}-toggle-map`}
      >
        <MapPin className="mr-1 h-4 w-4" />
        {showMap ? "Hide the map" : "Drop a pin on the map"}
      </Button>
      {mapError ? (
        showMap && <p className="text-sm text-gray-500">{mapError}. You can still search above.</p>
      ) : (
        // Kept while hidden, so the map is built once. `isolate` keeps the
        // map's own layers inside this box, under the suggestion list.
        <div className={showMap ? "relative z-0 isolate" : "hidden"}>
          <div ref={mapBox} className="h-64 w-full overflow-hidden rounded-xl border" data-testid={`${testIdPrefix}-map`} />
          <p className="mt-1 flex flex-wrap justify-between gap-x-3 text-xs text-gray-500">
            <span>Tap the map to drop a pin, or drag the pin to move it.</span>
            {engine !== "google" && <span data-testid={`${testIdPrefix}-map-credit`}>{OSM_CREDIT}</span>}
          </p>
        </div>
      )}
    </div>
  );
}
