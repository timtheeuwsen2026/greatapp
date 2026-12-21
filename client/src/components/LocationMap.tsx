import { ExternalLink, MapPin } from "lucide-react";
import { mapSearchUrl, mapTarget, type Coordinate } from "@shared/mapLink";

// One rule for the event page and the booking emails (@shared/mapLink).
export { mapSearchUrl, mapTarget };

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
