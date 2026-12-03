import { describe, it, expect } from "vitest";
import { pickerVisibleMedia } from "@/utils/mediaPicker";

const all = [{ id: "free" }, { id: "own" }, { id: "other" }];

describe("pickerVisibleMedia", () => {
  it("puts the post's own media first, then free media, and hides media held elsewhere", () => {
    expect(pickerVisibleMedia(all, new Set(["free"]), new Set(["own"]))).toEqual([{ id: "own" }, { id: "free" }]);
  });

  it("orders own media as given, not as listed, and never repeats one that is also free", () => {
    const visible = pickerVisibleMedia(all, new Set(["free", "own"]), new Set(["other", "own"]));
    expect(visible.map((media) => media.id)).toEqual(["other", "own", "free"]);
  });

  it("shows only free media for a post that holds nothing", () => {
    expect(pickerVisibleMedia(all, new Set(["free"]), new Set())).toEqual([{ id: "free" }]);
  });

  it("never invents media: ids missing from the list are ignored", () => {
    expect(pickerVisibleMedia(all, new Set(["gone"]), new Set(["also-gone"]))).toEqual([]);
  });
});
