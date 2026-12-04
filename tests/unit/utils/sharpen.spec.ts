import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { sharpenRgba } from "@/utils/sharpen";

// Soft edges and a gradient: something an unsharp mask visibly changes.
async function softPicture(): Promise<{ data: Buffer; width: number; height: number }> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90">
    <defs><linearGradient id="g"><stop offset="0" stop-color="#222"/><stop offset="1" stop-color="#ddd"/></linearGradient></defs>
    <rect width="120" height="90" fill="url(#g)"/><circle cx="40" cy="45" r="25" fill="#c8b080"/>
    <path d="M70 10 L110 80 L65 70 Z" fill="#304060"/></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).blur(0.8).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const meanDifference = (one: ArrayLike<number>, other: ArrayLike<number>): number => {
  let sum = 0;
  for (let index = 0; index < one.length; index++) sum += Math.abs(one[index] - other[index]);
  return sum / one.length;
};

describe("sharpenRgba", () => {
  it("lands much closer to sharp's own sharpening than the untouched picture", async () => {
    const { data, width, height } = await softPicture();
    const raw = { width, height, channels: 4 as const };
    const reference = await sharp(data, { raw }).sharpen({ sigma: 0.5 }).raw().toBuffer();
    const ours = new Uint8ClampedArray(data);
    sharpenRgba(ours, width, height, 0.5);

    const untouched = meanDifference(data, reference);
    expect(untouched).toBeGreaterThan(0.1);
    expect(meanDifference(ours, reference)).toBeLessThan(untouched / 2);
  });

  it("changes nothing at sigma 0, a flat colour, or the transparency channel", async () => {
    const { data, width, height } = await softPicture();
    const off = new Uint8ClampedArray(data);
    sharpenRgba(off, width, height, 0);
    expect(Buffer.from(off)).toEqual(data);

    const flat = new Uint8ClampedArray(Array.from({ length: 16 }, () => [100, 150, 200, 128]).flat());
    const before = Array.from(flat);
    sharpenRgba(flat, 4, 4, 0.5);
    expect(Array.from(flat)).toEqual(before);
  });
});
