/**
 * The Google Maps link of a place, as the event page and the booking emails
 * open it (one rule for both, so an email never opens a different place than
 * the page).
 */

export type Coordinate = number | string | null | undefined;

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
