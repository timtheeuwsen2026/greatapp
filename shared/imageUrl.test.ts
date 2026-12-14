import { describe, expect, it } from "vitest";
import { isSafeImageUrl, safeImageUrl, safeImageUrls, withSafeImageFields } from "./imageUrl";

const upload = "https://abc.supabase.co/storage/v1/object/public/uploads/user-1/images/3f2c.png";

describe("cover and photo URLs (Tim, 14 Dec)", () => {
  it("accepts our uploads and other full http(s) addresses", () => {
    expect(isSafeImageUrl(upload)).toBe(true);
    expect(isSafeImageUrl("http://example.com/a.jpg")).toBe(true);
    expect(safeImageUrl(`  ${upload}  `)).toBe(upload);
  });

  it("refuses site paths, blob:, data:, javascript: and junk", () => {
    for (const value of ["/venue", "venue", "//evil.example/x.png", "blob:https://x/1", "data:image/png;base64,xx",
      "javascript:alert(1)", "https://", "", "   ", null, undefined, 42, {}]) {
      expect(isSafeImageUrl(value)).toBe(false);
      expect(safeImageUrl(value)).toBeNull();
    }
  });

  it("keeps only the safe gallery entries", () => {
    expect(safeImageUrls([upload, "/venue", "data:x", " http://a.b/c.jpg "])).toEqual([upload, "http://a.b/c.jpg"]);
    expect(safeImageUrls("nope")).toEqual([]);
  });

  it("cleans a payload before it is saved, without touching fields it does not carry", () => {
    expect(withSafeImageFields({ coverImageUrl: "/venue", photoUrl: "blob:x", gallery: ["/a", upload] }))
      .toEqual({ coverImageUrl: "", photoUrl: null, gallery: [upload] });
    expect(withSafeImageFields({ coverImageUrl: upload })).toEqual({ coverImageUrl: upload });
    expect(withSafeImageFields({ title: "Run" })).toEqual({ title: "Run" });
    expect(withSafeImageFields({ coverImageUrl: null })).toEqual({ coverImageUrl: null });
  });
});
