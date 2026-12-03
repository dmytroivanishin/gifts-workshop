import { describe, it, expect } from "vitest";
import { coverAfterGalleryChange, savedMediaIds } from "@/app/admin/posts/[id]/postEditorMapping";
import type { PopulatedPost } from "@/types";

const position = { x: 1, y: 2, zoom: 1.5 };

describe("coverAfterGalleryChange", () => {
  it("keeps the cover while it is still in the gallery", () => {
    const gallery = [{ mediaId: "a", url: "a" }, { mediaId: "b", url: "b" }];
    expect(coverAfterGalleryChange(gallery, "b")).toEqual({ keep: true });
  });

  it("moves to the first media, with its crop, once the cover is gone", () => {
    const gallery = [{ mediaId: "b", url: "b", position }];
    expect(coverAfterGalleryChange(gallery, "a")).toEqual({ keep: false, coverId: "b", position });
  });

  it("takes the first media when no cover was chosen", () => {
    expect(coverAfterGalleryChange([{ mediaId: "a", url: "a" }], "")).toEqual({ keep: false, coverId: "a", position: null });
  });

  it("leaves no cover for an empty gallery", () => {
    expect(coverAfterGalleryChange([], "a")).toEqual({ keep: false, coverId: "", position: null });
  });
});

describe("savedMediaIds", () => {
  const post = (value: unknown): PopulatedPost => value as PopulatedPost;

  it("is empty without a post", () => {
    expect(savedMediaIds(undefined)).toEqual([]);
  });

  it("lists the gallery and the cover once each", () => {
    const stored = post({ media: [{ media: { id: "a" } }, { media: { id: "b" } }], poster: { id: "a" } });
    expect(savedMediaIds(stored)).toEqual(["a", "b"]);
  });

  it("includes a cover that is not in the gallery", () => {
    expect(savedMediaIds(post({ media: [], poster: { id: "c" } }))).toEqual(["c"]);
  });
});
