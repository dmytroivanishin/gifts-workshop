import { describe, it, expect } from "vitest";
import { coverFor, savedMediaIds } from "@/app/admin/posts/[id]/postEditorMapping";
import type { PopulatedPost } from "@/types";

const position = { x: 1, y: 2, zoom: 1.5 };
const gallery = [
  { mediaId: "a", url: "a" },
  { mediaId: "b", url: "b", position },
];

describe("coverFor", () => {
  it("keeps the current cover while it is in the gallery", () => {
    expect(coverFor(gallery, "b")?.mediaId).toBe("b");
  });

  it("takes the first photo, with its cropping, when the cover was removed or never chosen", () => {
    expect(coverFor([gallery[1]], "a")).toBe(gallery[1]);
    expect(coverFor(gallery, "")).toBe(gallery[0]);
  });

  it("has no cover for an empty gallery", () => {
    expect(coverFor([], "a")).toBeUndefined();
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
