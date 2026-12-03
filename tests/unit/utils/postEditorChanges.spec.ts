import { describe, it, expect } from "vitest";
import { sameFormValues } from "@/app/admin/posts/[id]/postEditorMapping";

const stored = { title: { ru: "Заяц" }, description: {}, price: null, tagsIds: ["a"], media: [{ mediaId: "m", order: 1 }] };

describe("sameFormValues", () => {
  it("sees no change in an untouched form, whatever is missing, undefined or empty", () => {
    expect(sameFormValues({ ...stored, description: { ru: "" }, categoryId: "" }, { ...stored, posterId: undefined })).toBe(true);
    expect(sameFormValues({ ...stored, media: [{ mediaId: "m", order: 1, position: undefined }] }, stored)).toBe(true);
  });

  it("sees a change of text, of price, of tags and of photos alone", () => {
    expect(sameFormValues({ ...stored, title: { ru: "Кот" } }, stored)).toBe(false);
    expect(sameFormValues({ ...stored, title: { ru: "" } }, stored)).toBe(false);
    expect(sameFormValues({ ...stored, price: 0 }, stored)).toBe(false);
    expect(sameFormValues({ ...stored, tagsIds: [] }, stored)).toBe(false);
    expect(sameFormValues({ ...stored, media: [{ mediaId: "other", order: 1 }] }, stored)).toBe(false);
    expect(sameFormValues({ ...stored, media: [] }, stored)).toBe(false);
  });
});
