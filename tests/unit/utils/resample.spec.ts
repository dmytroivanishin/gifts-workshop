import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { resampleRgba } from "@/utils/resample";

describe("resampleRgba", () => {
  it("gives nearly the same picture as sharp's Lanczos resize", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#e8e0d0"/>
      <circle cx="100" cy="120" r="70" fill="#a05030"/><path d="M180 20 L300 220 L160 190 Z" fill="#204060"/>
      <g stroke="#111" stroke-width="3">${Array.from({ length: 12 }, (_, i) => `<line x1="${i * 27}" y1="0" x2="${i * 27 + 40}" y2="240"/>`).join("")}</g></svg>`;
    const { data } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const from = { width: 320, height: 240 };
    const to = { width: 200, height: 150 };
    const reference = await sharp(data, { raw: { ...from, channels: 4 } }).resize(to.width, to.height, { kernel: "lanczos3" }).raw().toBuffer();

    const ours = resampleRgba(new Uint8ClampedArray(data), from, to);

    expect(ours.length).toBe(reference.length);
    let sum = 0;
    for (let index = 0; index < ours.length; index++) sum += Math.abs(ours[index] - reference[index]);
    expect(sum / ours.length).toBeLessThan(1.5);
  });

  it("keeps a flat colour flat", () => {
    const source = new Uint8ClampedArray(Array.from({ length: 100 }, () => [90, 120, 150, 255]).flat());
    const result = resampleRgba(source, { width: 10, height: 10 }, { width: 3, height: 3 });
    expect(Array.from(result)).toEqual(Array.from({ length: 9 }, () => [90, 120, 150, 255]).flat());
  });
});
