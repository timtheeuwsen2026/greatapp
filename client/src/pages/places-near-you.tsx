import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Crosshair, List, Map as MapIcon, MapPin } from "lucide-react";
import Navigation from "@/components/navigation";
import { loadLeaflet } from "@/components/PlaceFinder";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useCity } from "@/hooks/useCity";
import { DEFAULT_CITY, inCity, liveCityByName } from "@shared/cities";
import {
  CITY_CENTRES,
  DEFAULT_RADIUS,
  OSM_CREDIT,
  PLACE_CATEGORIES,
  distanceMetres,
  formatDistance,
  nearbyPlaces,
  sourceName,
  type NearbyPlace,
  type PlaceCategoryId,
} from "@/lib/nearbyPlaces";
import { ideaFlowHrefWithPlace, venueClaimHref } from "@/lib/placeHandoff";

/**
 * Places near you (Tim, point 9; board ST4).
 *
 * Places on Great come first (green): they can say yes to a collab right away.
 * Places from OpenStreetMap (grey) can still be used as a meeting point by
 * anyone: "Add to my event" opens the idea flow with the place filled in. An
 * owner can claim a grey place later through venue onboarding, prefilled.
 */

type GreatVenue = {
  id: string;
  name: string;
  slug?: string | null;
  city?: string | null;
  friendlyAddress?: string | null;
  location?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
};

type Row =
  | { kind: "great"; id: string; name: string; area: string | null; lat: number | null; lng: number | null; distance: number | null; venue: GreatVenue }
  | { kind: "osm"; id: string; name: string; area: string | null; lat: number; lng: number; distance: number; place: NearbyPlace };

const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export default function PlacesNearYou() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { city: chosenCity } = useCity();
  const city = liveCityByName(chosenCity)?.name ?? DEFAULT_CITY;
  const [category, setCategory] = useState<PlaceCategoryId | "all">("all");
  const [view, setView] = useState<"list" | "map">("list");
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  const centre = useMemo(() => here ?? CITY_CENTRES[city] ?? CITY_CENTRES[DEFAULT_CITY], [here, city]);

  const categories = category === "all" ? PLACE_CATEGORIES.map((entry) => entry.id) : [category];
  const osm = useQuery<NearbyPlace[]>({
    queryKey: ["osm-places", categories.join(","), centre.lat.toFixed(3), centre.lng.toFixed(3)],
    queryFn: () => nearbyPlaces(categories, centre, DEFAULT_RADIUS),
    staleTime: 60 * 60 * 1000,
    retry: 1,
  });
  const venues = useQuery<GreatVenue[]>({ queryKey: ["/api/venues"], staleTime: 5 * 60 * 1000 });

  const rows: Row[] = useMemo(() => {
    const great: Row[] = (venues.data ?? [])
      .filter((venue) => inCity(venue.city, city))
      .map((venue) => {
        const lat = venue.latitude != null && venue.latitude !== "" ? Number(venue.latitude) : null;
        const lng = venue.longitude != null && venue.longitude !== "" ? Number(venue.longitude) : null;
        const placed = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng);
        return {
          kind: "great" as const,
          id: `great-${venue.id}`,
          name: venue.name,
          area: venue.friendlyAddress || null,
          lat: placed ? lat : null,
          lng: placed ? lng : null,
          distance: placed ? distanceMetres(centre, { lat: lat!, lng: lng! }) : null,
          venue,
        };
      })
      // Near this centre, or with no pin at all (still in the city).
      .filter((row) => row.distance == null || row.distance <= DEFAULT_RADIUS * 2)
      .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
    const greatNames = new Set(great.map((row) => fold(row.name)));
    const grey: Row[] = (osm.data ?? [])
      .filter((place) => !greatNames.has(fold(place.name)))
      .map((place) => ({ kind: "osm" as const, id: place.id, name: place.name, area: place.area, lat: place.lat, lng: place.lng, distance: place.distance, place }));
    // Great venues are only filtered by category when "All" is picked: they have no OSM category.
    return [...(category === "all" ? great : []), ...grey];
  }, [venues.data, osm.data, city, centre, category]);

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      toast({ title: "Location is not available here", description: `Showing places around the centre of ${city}.` });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => setHere({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => toast({ title: "Could not get your location", description: `Showing places around the centre of ${city}.` }),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 10 * 60 * 1000 },
    );
  };

  const addToEvent = (row: Row) => {
    const label = [row.name, row.kind === "osm" ? row.place.address : row.venue.friendlyAddress, city].filter(Boolean).join(", ");
    navigate(ideaFlowHrefWithPlace({ label, city, lat: row.lat, lng: row.lng, venueId: row.kind === "great" ? row.venue.id : null }));
  };

  const inviteToGreat = async (place: NearbyPlace) => {
    const url = `${window.location.origin}${venueClaimHref({ name: place.name, address: place.address, city })}`;
    const text = `${place.name}: groups want to meet at your place. Claim it on Great and open slots:`;
    try {
      if (navigator.share) {
        await navigator.share({ title: `Claim ${place.name} on Great`, text, url });
        return;
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      toast({ title: "Invite link copied", description: "Send it to the owner. The link opens Great's venue sign-up with the place filled in." });
    } catch {
      // Closing the share sheet is not an error worth showing.
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Navigation />
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-24">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Places near you</h1>
            <p className="text-sm text-gray-600">{here ? "Around where you are" : `Around the centre of ${city}`}</p>
          </div>
          <div className="inline-flex rounded-full bg-gray-100 p-1">
            <button type="button" onClick={() => setView("map")} aria-pressed={view === "map"} className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${view === "map" ? "bg-white shadow-sm" : "text-gray-600"}`} data-testid="toggle-places-map">
              <MapIcon className="h-4 w-4" /> Map
            </button>
            <button type="button" onClick={() => setView("list")} aria-pressed={view === "list"} className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${view === "list" ? "bg-white shadow-sm" : "text-gray-600"}`} data-testid="toggle-places-list">
              <List className="h-4 w-4" /> List
            </button>
          </div>
        </div>

        <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1">
          {[{ id: "all" as const, label: "All" }, ...PLACE_CATEGORIES].map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setCategory(entry.id)}
              className={`flex-none rounded-full border px-3 py-1.5 text-sm ${category === entry.id ? "border-gray-900 bg-gray-900 text-white" : "bg-white text-gray-700"}`}
              data-testid={`chip-places-${entry.id}`}
            >
              {entry.label}
            </button>
          ))}
          <button type="button" onClick={useMyLocation} className="flex flex-none items-center gap-1 rounded-full border bg-white px-3 py-1.5 text-sm text-indigo-700" data-testid="button-places-near-me">
            <Crosshair className="h-4 w-4" /> Near me
          </button>
        </div>

        {view === "map" && <PlacesMap centre={centre} rows={rows} />}

        {osm.isError && (
          <Card className="mb-3 border-amber-200 bg-amber-50">
            <CardContent className="py-4 text-sm text-amber-900">
              Places from the map are not available right now. {category === "all" ? "Places on Great are still listed." : ""}{" "}
              <button type="button" className="underline" onClick={() => osm.refetch()}>Try again</button>
            </CardContent>
          </Card>
        )}

        {osm.isFetching && rows.length > 0 && (
          <p className="mb-2 text-xs text-gray-500" data-testid="places-still-looking">Looking for more places on the map…</p>
        )}

        {osm.isLoading && rows.length === 0 ? (
          <p className="text-sm text-gray-500">Looking around…</p>
        ) : rows.length === 0 && !osm.isError ? (
          <Card className="border-dashed"><CardContent className="py-8 text-center text-sm text-gray-500">Nothing found nearby. Try another filter or Near me.</CardContent></Card>
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => {
              const claimable = row.kind === "osm" && PLACE_CATEGORIES.find((entry) => entry.id === row.place.category)?.claimable;
              return (
                <li key={row.id}>
                  <Card data-testid={`place-row-${row.id}`}>
                    <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                      <span className={`mt-0.5 h-3 w-3 flex-none rounded-full ${row.kind === "great" ? "bg-emerald-500" : "bg-gray-400"}`} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-gray-900">{row.name}</p>
                        <p className="truncate text-xs text-gray-500">
                          {[row.area, row.distance != null ? formatDistance(row.distance) : null].filter(Boolean).join(" · ")}
                        </p>
                        <div className="text-xs">
                          {row.kind === "great" ? <Badge className="bg-emerald-100 font-normal text-emerald-800 hover:bg-emerald-100">On Great</Badge> : <span className="text-gray-500">From the map</span>}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {row.kind === "great" && row.venue.slug && (
                          <Button size="sm" variant="outline" onClick={() => navigate(`/v/${row.venue.slug}`)}>Collab</Button>
                        )}
                        <Button size="sm" onClick={() => addToEvent(row)} data-testid={`button-add-place-${row.id}`}>Add to my event</Button>
                        {claimable && row.kind === "osm" && (
                          <Button size="sm" variant="ghost" onClick={() => inviteToGreat(row.place)} data-testid={`button-invite-place-${row.id}`}>Invite to Great</Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}

        <p className="mt-6 text-xs text-gray-500">
          Green places are on Great and can say yes right away. Grey places come from OpenStreetMap, so anyone can still
          use them as a meeting point; their owner can claim them on Great later.
        </p>
        <p className="mt-2 text-xs text-gray-500">
          <MapPin className="mr-1 inline h-3 w-3" />
          Map data {OSM_CREDIT} · via {sourceName()}
        </p>
      </main>
    </div>
  );
}

function PlacesMap({ centre, rows }: { centre: { lat: number; lng: number }; rows: Row[] }) {
  const box = useRef<HTMLDivElement | null>(null);
  const map = useRef<any>(null);
  const layer = useRef<any>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadLeaflet()
      .then((L) => {
        if (cancelled || !box.current) return;
        if (!map.current) {
          map.current = L.map(box.current).setView([centre.lat, centre.lng], 15);
          L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: OSM_CREDIT }).addTo(map.current);
        } else {
          map.current.setView([centre.lat, centre.lng]);
        }
        layer.current?.remove();
        layer.current = L.layerGroup().addTo(map.current);
        for (const row of rows) {
          if (row.lat == null || row.lng == null) continue;
          L.circleMarker([row.lat, row.lng], {
            radius: 7,
            color: row.kind === "great" ? "#059669" : "#6b7280",
            fillColor: row.kind === "great" ? "#10b981" : "#9ca3af",
            fillOpacity: 0.9,
            weight: 2,
          }).bindPopup(row.name).addTo(layer.current);
        }
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [centre.lat, centre.lng, rows]);

  useEffect(() => () => {
    map.current?.remove();
    map.current = null;
  }, []);

  if (failed) return <p className="mb-3 text-sm text-gray-500">The map could not load. The list below still works.</p>;
  return <div ref={box} className="mb-3 h-72 w-full overflow-hidden rounded-xl border sm:h-96" data-testid="places-map" />;
}
