/**
 * Cover and photo URLs (Tim, 14 Dec: an idea card showed a page instead of its
 * photo). A cover is only ever a full http(s) address of a picture, such as
 * our own uploads (https://<project>.supabase.co/storage/v1/object/public/uploads/...).
 * Anything else (a site-relative path, blob:, data:, javascript:, a typo) is
 * dropped on save, so a card can never point at something that is not an image.
 */

const MAX_IMAGE_URL_LENGTH = 2048;

/** True for an absolute http(s) URL with a host. */
export function isSafeImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_IMAGE_URL_LENGTH) return false;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname;
  } catch {
    return false;
  }
}

/** The trimmed URL when it is a safe image URL, otherwise null. */
export function safeImageUrl(value: unknown): string | null {
  return isSafeImageUrl(value) ? value.trim() : null;
}

/** Only the safe URLs of a gallery, trimmed. Anything that is not a list gives an empty list. */
export function safeImageUrls(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values.map(safeImageUrl).filter((url): url is string => url !== null);
}

/**
 * For a payload about to be saved: replaces `coverImageUrl` / `photoUrl` with
 * the safe URL and keeps only safe gallery entries. An unsafe cover becomes ""
 * (how drafts and events say "no cover"), an unsafe photo null. Fields that are
 * not in the payload stay out of it, so a partial update does not clear them.
 */
export function withSafeImageFields<T extends Record<string, any>>(payload: T): T {
  if (!payload || typeof payload !== "object") return payload;
  const next: Record<string, any> = { ...payload };
  if ("coverImageUrl" in next && next.coverImageUrl !== undefined && next.coverImageUrl !== null) {
    next.coverImageUrl = safeImageUrl(next.coverImageUrl) ?? "";
  }
  if ("photoUrl" in next && next.photoUrl !== undefined && next.photoUrl !== null) {
    next.photoUrl = safeImageUrl(next.photoUrl);
  }
  if ("gallery" in next && next.gallery !== undefined && next.gallery !== null) {
    next.gallery = safeImageUrls(next.gallery);
  }
  return next as T;
}
