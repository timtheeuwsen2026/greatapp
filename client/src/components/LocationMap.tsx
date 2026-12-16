import { ExternalLink, MapPin } from "lucide-react";

type Coordinate = number | string | null | undefined;

/** A usable latitude or longitude, or null for blank, missing or out of range. */
function toCoordinate(value: Coordinate, limit: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * What Google is asked for. With the event's coordinates, the coordinates:
 * the exact place, whatever the words say. Without them, the words (venue,
 * address) plus the city when the words do not already name it, so "Rooftop
 * of Hotel Test" is looked for in Barcelona and not in the first city of that
 * name Google knows.
 */
export function mapTarget({
  name,
  address,
  city,
  latitude,
  longitude,
}: {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  latitude?: Coordinate;
  longitude?: Coordinate;
}): { query: string; term: string } | null {
  const text = [name, address].filter(Boolean).join(", ").trim();
  const lat = toCoordinate(latitude, 90);
  const lng = toCoordinate(longitude, 180);
  if (lat !== null && lng !== null) {
    return { query: text || `${lat}, ${lng}`, term: `${lat},${lng}` };
  }
  if (!text) return null;
  const town = String(city ?? "").trim();
  const query = town && !plain(text).includes(plain(town)) ? `${text}, ${town}` : text;
  return { query, term: query };
}

export function mapSearchUrl(target: { term: string }): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(target.term)}`;
}

/**
 * Where the event actually is, on a map.
 *
 * Uses Google's keyless embed endpoint on purpose: a Maps JavaScript API key
 * would have to be provisioned, billed and rotated before a single participant
 * could see where they are going, and this needs none of that.
 */
export function LocationMap({
  address,
  name,
  city,
  latitude,
  longitude,
  className = "",
  height = 260,
}: {
  /** Street address, or whatever the creator typed as the location. */
  address?: string | null;
  /** Venue name, prepended so a well-known place resolves more precisely. */
  name?: string | null;
  /** The event's city, added to the words when they do not name it. */
  city?: string | null;
  /** The event's pin, when it has one: used instead of the words. */
  latitude?: Coordinate;
  longitude?: Coordinate;
  className?: string;
  height?: number;
}) {
  const target = mapTarget({ name, address, city, latitude, longitude });
  if (!target) return null;
  const { query } = target;

  return (
    <div className={className} data-testid="location-map">
      <div
        className="overflow-hidden rounded-lg border bg-gray-100"
        style={{ height }}
      >
        <iframe
          title={`Map of ${query}`}
          src={`https://www.google.com/maps?q=${encodeURIComponent(target.term)}&output=embed`}
          className="h-full w-full border-0"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          allowFullScreen
          data-testid="location-map-frame"
        />
      </div>
      <a
        href={mapSearchUrl(target)}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        data-testid="location-map-link"
      >
        <MapPin className="h-4 w-4" />
        Open in Google Maps
        <ExternalLink className="h-3 w-3" />
      </a>
    </div>
  );
}

export default LocationMap;

/**
 * An address that opens in Google Maps.
 *
 * Every address on the platform was plain text, so a participant standing
 * outside on the morning of a run had to retype it into their phone. Used
 * anywhere an address is shown but a full map would be too much.
 */
export function AddressLink({
  address,
  name,
  city,
  latitude,
  longitude,
  className = "",
  showIcon = true,
  "data-testid": testId,
}: {
  address?: string | null;
  /** Venue name, prepended so a well-known place resolves more precisely. */
  name?: string | null;
  /** The same city and pin the map gets, so the link opens the same place. */
  city?: string | null;
  latitude?: Coordinate;
  longitude?: Coordinate;
  className?: string;
  showIcon?: boolean;
  "data-testid"?: string;
}) {
  const label = address || name;
  if (!label) return null;

  const target = mapTarget({ name, address, city, latitude, longitude });

  return (
    <a
      href={target ? mapSearchUrl(target) : undefined}
      target="_blank"
      rel="noopener noreferrer"
      // Stops the link from also triggering a card that wraps it.
      onClick={(event) => event.stopPropagation()}
      className={`inline-flex items-center gap-1.5 hover:text-primary hover:underline ${className}`}
      title="Open in Google Maps"
      data-testid={testId ?? "address-link"}
    >
      {showIcon && <MapPin className="h-4 w-4 shrink-0" />}
      <span>{label}</span>
    </a>
  );
}
