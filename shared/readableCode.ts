/**
 * Stored codes in plain words (Tim, 5 Dec: amenities showed "sound_system",
 * "full_kitchen", "air_conditioning"). Known codes get their own wording; any
 * other snake_case or kebab-case code becomes "Sound system". Text that is
 * already written for people is left as it is.
 */
const KNOWN: Record<string, string> = {
  wifi: "Wi-Fi",
  wi_fi: "Wi-Fi",
  ac: "Air conditioning",
  air_conditioning: "Air conditioning",
  av: "AV equipment",
  av_equipment: "AV equipment",
  pa_system: "PA system",
  tv: "TV",
  bbq: "BBQ",
  ev_charging: "EV charging",
  wheelchair_accessible: "Wheelchair accessible",
  full_kitchen: "Full kitchen",
  sound_system: "Sound system",
};

export function readableCode(value: unknown): string {
  if (value && typeof value === "object") {
    const named = (value as { name?: unknown; label?: unknown }).label ?? (value as { name?: unknown }).name;
    return readableCode(named);
  }
  const text = String(value ?? "").trim();
  if (!text) return "";
  const key = text.toLowerCase();
  if (KNOWN[key]) return KNOWN[key];
  // Only codes are rewritten: no spaces, and an underscore or dash, or all lower case.
  if (/\s/.test(text) || !/^[a-z0-9_-]+$/i.test(text) || (!/[_-]/.test(text) && text !== key)) return text;
  const words = key.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
