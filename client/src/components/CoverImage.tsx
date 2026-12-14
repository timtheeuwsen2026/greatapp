import { useEffect, useState, type ImgHTMLAttributes, type ReactNode } from "react";

/**
 * A cover or idea photo that falls back to the card's own placeholder when the
 * picture is missing or does not load (Tim, 14 Dec). A URL that is not a
 * picture, or one that has gone away, then shows the neutral placeholder
 * instead of a broken image.
 */
export function CoverImage({
  src,
  fallback,
  alt = "",
  ...imgProps
}: Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & {
  src: string | null | undefined;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  // A new picture gets a new chance.
  useEffect(() => setFailed(false), [src]);
  if (!src || !src.trim() || failed) return <>{fallback}</>;
  return <img {...imgProps} src={src} alt={alt} onError={() => setFailed(true)} />;
}
