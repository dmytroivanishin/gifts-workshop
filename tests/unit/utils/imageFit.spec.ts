import { describe, it, expect } from "vitest";
import { fitInside, sourceFormat } from "@/utils/imageFit";

describe("fitInside", () => {
  it.each([
    [{ width: 4000, height: 3000 }, 1200, { width: 1200, height: 900 }],
    [{ width: 3000, height: 4000 }, 500, { width: 375, height: 500 }],
    [{ width: 896, height: 1195 }, 1200, { width: 896, height: 1195 }],
    [{ width: 5000, height: 1 }, 500, { width: 500, height: 1 }],
  ])("%o into %i", (size, max, expected) => {
    expect(fitInside(size, max)).toEqual(expected);
  });
});

describe("sourceFormat", () => {
  it.each([
    [[0xff, 0xd8, 0xff, 0xe1], "jpeg"],
    [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "png"],
    [[0x47, 0x49, 0x46, 0x38], undefined],
    [[], undefined],
  ])("reads %o as %s", (head, expected) => {
    expect(sourceFormat(new Uint8Array(head))).toBe(expected);
  });
});
