/**
 * Places near you from OpenStreetMap (Tim, point 9; board ST4).
 *
 *  - With VITE_GEOAPIFY_KEY set: the Geoapify Places API (OpenStreetMap data).
 *  - Without a key: the public Overpass API, straight on OpenStreetMap.
 *
 * Studios (yoga, pilates, dance) have no Geoapify category, so they always come
 * from Overpass. Answers are kept for a day in this browser, so moving between
 * filters, or coming back, does not ask again. Showing them needs the credit
 * "© OpenStreetMap contributors".
 */

export type PlaceCategoryId = "cafes" | "parks" | "studios" | "gyms" | "coworking";

export type NearbyPlace = {
  id: string;
  name: string;
  category: PlaceCategoryId;
  /** Neighbourhood, when OpenStreetMap has one. */
  area: string | null;
  /** Street and number. */
  address: string | null;
  lat: number;
  lng: number;
  /** Metres from the centre searched around. */
  distance: number;
};

export const PLACE_CATEGORIES: Array<{
  id: PlaceCategoryId;
  label: string;
  /** Geoapify category ids, or null when only Overpass has them. */
  geoapify: string | null;
  /** Overpass filters, each one `nwr[...]` statement. */
  overpass: string[];
  /** Can an owner claim it on Great? A park has no owner. */
  claimable: boolean;
}> = [
  { id: "cafes", label: "Cafés", geoapify: "catering.cafe", overpass: ['["amenity"="cafe"]'], claimable: true },
  { id: "parks", label: "Parks", geoapify: "leisure.park", overpass: ['["leisure"="park"]'], claimable: false },
  { id: "studios", label: "Studios", geoapify: null, overpass: ['["sport"~"yoga|pilates|dance"]', '["leisure"="dance"]'], claimable: true },
  { id: "gyms", label: "Gyms", geoapify: "sport.fitness.fitness_centre", overpass: ['["leisure"="fitness_centre"]'], claimable: true },
  { id: "coworking", label: "Coworking", geoapify: "office.coworking", overpass: ['["amenity"="coworking_space"]', '["office"="coworking"]'], claimable: true },
];

/** City centres, when the visitor does not share where they are. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Barcelona: { lat: 41.3874, lng: 2.1686 },
  Amsterdam: { lat: 52.3676, lng: 4.9041 },
};

export const OSM_CREDIT = "© OpenStreetMap contributors";
export const DEFAULT_RADIUS = 1500;

const GEOAPIFY_KEY = (import.meta as any).env?.VITE_GEOAPIFY_KEY as string | undefined;
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const CACHE_PREFIX = "great.places.";
const CACHE_TTL = 24 * 60 * 60 * 1000;
const PER_CATEGORY = 40;

export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (value: number) => (value * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.sqrt(h)));
}

/** "300 m", "1.1 km". */
export function formatDistance(metres: number): string {
  if (!Number.isFinite(metres)) return "";
  if (metres < 1000) return `${Math.max(10, Math.round(metres / 10) * 10)} m`;
  return `${(metres / 1000).toFixed(1)} km`;
}

/** The Overpass query for some categories around a point. */
export function overpassQuery(categories: PlaceCategoryId[], centre: { lat: number; lng: number }, radius = DEFAULT_RADIUS): string {
  const around = `(around:${Math.round(radius)},${centre.lat.toFixed(5)},${centre.lng.toFixed(5)})`;
  const statements = PLACE_CATEGORIES
    .filter((category) => categories.includes(category.id))
    .flatMap((category) => category.overpass.map((filter) => `nwr${filter}["name"]${around};`));
  return `[out:json][timeout:20];(${statements.join("")});out center tags 200;`;
}

function categoryOfTags(tags: Record<string, string>, wanted: PlaceCategoryId[]): PlaceCategoryId | null {
  const checks: Array<[PlaceCategoryId, boolean]> = [
    ["cafes", tags.amenity === "cafe"],
    ["parks", tags.leisure === "park"],
    ["studios", /yoga|pilates|dance/.test(tags.sport ?? "") || tags.leisure === "dance"],
    ["gyms", tags.leisure === "fitness_centre"],
    ["coworking", tags.amenity === "coworking_space" || tags.office === "coworking"],
  ];
  return checks.find(([id, match]) => match && wanted.includes(id))?.[0] ?? null;
}

/** Overpass elements as places, nearest first. */
export function fromOverpass(data: any, centre: { lat: number; lng: number }, wanted: PlaceCategoryId[]): NearbyPlace[] {
  const out: NearbyPlace[] = [];
  for (const element of data?.elements ?? []) {
    const tags = element?.tags ?? {};
    const lat = Number(element?.lat ?? element?.center?.lat);
    const lng = Number(element?.lon ?? element?.center?.lon);
    const category = categoryOfTags(tags, wanted);
    if (!tags.name || !category || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const street = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
    out.push({
      id: `osm-${element.type}-${element.id}`,
      name: String(tags.name),
      category,
      area: tags["addr:suburb"] || tags["addr:district"] || tags["addr:neighbourhood"] || null,
      address: street || null,
      lat,
      lng,
      distance: distanceMetres(centre, { lat, lng }),
    });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

/** Geoapify features as places, nearest first. */
export function fromGeoapify(data: any, centre: { lat: number; lng: number }, category: PlaceCategoryId): NearbyPlace[] {
  const out: NearbyPlace[] = [];
  for (const feature of data?.features ?? []) {
    const props = feature?.properties ?? {};
    const lat = Number(props.lat);
    const lng = Number(props.lon);
    if (!props.name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    out.push({
      id: `geo-${props.place_id ?? `${lat},${lng}`}`,
      name: String(props.name),
      category,
      area: props.suburb || props.district || props.quarter || null,
      address: [props.street, props.housenumber].filter(Boolean).join(" ") || null,
      lat,
      lng,
      distance: Number.isFinite(Number(props.distance)) ? Number(props.distance) : distanceMetres(centre, { lat, lng }),
    });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

function readCache(key: string): NearbyPlace[] | null {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.at) > CACHE_TTL || !Array.isArray(parsed.places)) return null;
    return parsed.places;
  } catch {
    return null;
  }
}

function writeCache(key: string, places: NearbyPlace[]) {
  try {
    window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), places }));
  } catch {
    // A full or blocked storage only means asking again next time.
  }
}

const inFlight = new Map<string, Promise<NearbyPlace[]>>();

async function fetchJson(url: string, init?: RequestInit): Promise<any> {
  const response = await fetch(url, { ...init, headers: { Accept: "application/json", ...(init?.headers ?? {}) } });
  if (!response.ok) throw new Error(`Places could not load (${response.status})`);
  return response.json();
}

async function loadCategory(category: PlaceCategoryId, centre: { lat: number; lng: number }, radius: number): Promise<NearbyPlace[]> {
  // About 100 m: moving a little does not ask again.
  const key = `${category}:${centre.lat.toFixed(3)},${centre.lng.toFixed(3)}:${radius}`;
  const cached = readCache(key);
  if (cached) return cached;
  const running = inFlight.get(key);
  if (running) return running;

  const definition = PLACE_CATEGORIES.find((entry) => entry.id === category)!;
  const request = (async () => {
    let places: NearbyPlace[];
    if (GEOAPIFY_KEY && definition.geoapify) {
      const url = `https://api.geoapify.com/v2/places?categories=${definition.geoapify}`
        + `&filter=circle:${centre.lng},${centre.lat},${radius}&bias=proximity:${centre.lng},${centre.lat}`
        + `&limit=${PER_CATEGORY}&lang=en&apiKey=${GEOAPIFY_KEY}`;
      places = fromGeoapify(await fetchJson(url), centre, category);
    } else {
      const body = new URLSearchParams({ data: overpassQuery([category], centre, radius) });
      places = fromOverpass(await oneAtATime(() => fetchJson(OVERPASS_URL, { method: "POST", body })), centre, [category]).slice(0, PER_CATEGORY);
    }
    writeCache(key, places);
    return places;
  })();
  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
}

// The public Overpass server answers "too many requests" (429) to several
// queries at once, so they wait for each other.
let overpassChain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = overpassChain.then(task, task);
  overpassChain = run.catch(() => undefined);
  return run;
}

/** Places around a centre, in one or all categories, nearest first. */
export async function nearbyPlaces(
  categories: PlaceCategoryId[],
  centre: { lat: number; lng: number },
  radius = DEFAULT_RADIUS,
): Promise<NearbyPlace[]> {
  const keyOf = (category: PlaceCategoryId) => `${category}:${centre.lat.toFixed(3)},${centre.lng.toFixed(3)}:${radius}`;
  const byGeoapify = (category: PlaceCategoryId) => !!GEOAPIFY_KEY && !!PLACE_CATEGORIES.find((entry) => entry.id === category)?.geoapify;
  // Categories Overpass answers and not cached yet go in ONE request: the
  // public server refuses several at once (429), and one by one is slow.
  const missingOverpass = categories.filter((category) => !byGeoapify(category) && !readCache(keyOf(category)));
  if (missingOverpass.length > 1) {
    try {
      const body = new URLSearchParams({ data: overpassQuery(missingOverpass, centre, radius) });
      const found = fromOverpass(await oneAtATime(() => fetchJson(OVERPASS_URL, { method: "POST", body })), centre, missingOverpass);
      for (const category of missingOverpass) {
        writeCache(keyOf(category), found.filter((place) => place.category === category).slice(0, PER_CATEGORY));
      }
    } catch {
      // Falls back to one request per category below.
    }
  }
  // One category that fails (rate limit, timeout) does not empty the others.
  const settled = await Promise.allSettled(categories.map((category) => loadCategory(category, centre, radius)));
  const lists = settled.map((result) => (result.status === "fulfilled" ? result.value : []));
  if (settled.length > 0 && settled.every((result) => result.status === "rejected")) {
    throw (settled[0] as PromiseRejectedResult).reason;
  }
  const seen = new Set<string>();
  return lists
    .flat()
    .filter((place) => (seen.has(place.id) ? false : (seen.add(place.id), true)))
    .sort((a, b) => a.distance - b.distance);
}

export function sourceName(): string {
  return GEOAPIFY_KEY ? "Geoapify (OpenStreetMap data)" : "OpenStreetMap (Overpass)";
}
