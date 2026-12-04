import { describe, it, expect, vi } from "vitest";
import { sharpCardSource } from "@/utils/cardImage";

// The expected widths below are for a 500px thumbnail; the test environment configures another size.
vi.mock("@/utils/mediaSizes", () => ({ THUMBNAIL_MAX_PX: 500 }));

const media = (width: number, height: number) => ({ thumbnailUrl: "/t.jpg", originalUrl: "/p.jpg", width, height });

describe("sharpCardSource", () => {
  it("offers both files with their real widths", () => {
    expect(sharpCardSource(media(900, 1200))?.srcSet).toBe("/t.jpg 375w, /p.jpg 900w");
    expect(sharpCardSource(media(1200, 900))?.srcSet).toBe("/t.jpg 500w, /p.jpg 1200w");
  });

  it("asks for more pixels for a landscape picture and for a zoomed crop", () => {
    expect(sharpCardSource(media(900, 1200))?.sizes).toContain("calc((100vw - 48px) * 1)");
    expect(sharpCardSource(media(1200, 900))?.sizes).toContain("calc((100vw - 48px) * 1.33)");
    expect(sharpCardSource(media(900, 1200), 2)?.sizes).toContain("(min-width: 1280px) calc(391px * 2)");
  });

  it("offers nothing when there is nothing sharper than the thumbnail", () => {
    expect(sharpCardSource(media(400, 300))).toBeUndefined();
    expect(sharpCardSource({ ...media(900, 1200), originalUrl: "" })).toBeUndefined();
    expect(sharpCardSource(media(0, 0))).toBeUndefined();
  });
});
