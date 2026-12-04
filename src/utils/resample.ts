// Lanczos (3 lobes) resizing, the filter sharp uses. A canvas shrinks softer, and differently in every
// browser; this gives the same sharpness everywhere. Both pictures are RGBA, 4 bytes per pixel.
import type { Size } from "@/utils/imageFit";

const LOBES = 3;

interface Weights {
  start: number;
  values: Float32Array;
}

function lanczos(x: number): number {
  if (x === 0) return 1;
  if (Math.abs(x) >= LOBES) return 0;
  const angle = Math.PI * x;
  return (LOBES * Math.sin(angle) * Math.sin(angle / LOBES)) / (angle * angle);
}

// For every target position: which source positions feed it, and how much.
function weightsFor(from: number, to: number): Weights[] {
  const scale = from / to;
  const stretch = Math.max(1, scale);
  const reach = LOBES * stretch;
  return Array.from({ length: to }, (_, index) => {
    const centre = (index + 0.5) * scale - 0.5;
    const start = Math.max(0, Math.ceil(centre - reach));
    const end = Math.min(from - 1, Math.floor(centre + reach));
    const values = new Float32Array(end - start + 1);
    let total = 0;
    for (let position = start; position <= end; position++) {
      const weight = lanczos((position - centre) / stretch);
      values[position - start] = weight;
      total += weight;
    }
    for (let at = 0; at < values.length; at++) values[at] /= total;
    return { start, values };
  });
}

// The result is always opaque: callers have already put the picture on a white background.
export function resampleRgba(source: Uint8ClampedArray, from: Size, to: Size): Uint8ClampedArray<ArrayBuffer> {
  const columns = weightsFor(from.width, to.width);
  const rows = weightsFor(from.height, to.height);

  // First across: from.height rows, each to.width wide.
  const narrow = new Uint8ClampedArray(to.width * from.height * 3);
  for (let y = 0; y < from.height; y++) {
    for (let x = 0; x < to.width; x++) {
      const { start, values } = columns[x];
      let red = 0;
      let green = 0;
      let blue = 0;
      let at = (y * from.width + start) * 4;
      for (let step = 0; step < values.length; step++, at += 4) {
        red += source[at] * values[step];
        green += source[at + 1] * values[step];
        blue += source[at + 2] * values[step];
      }
      const out = (y * to.width + x) * 3;
      narrow[out] = red;
      narrow[out + 1] = green;
      narrow[out + 2] = blue;
    }
  }

  // Then down.
  const result = new Uint8ClampedArray(to.width * to.height * 4);
  const rowLength = to.width * 3;
  for (let y = 0; y < to.height; y++) {
    const { start, values } = rows[y];
    for (let x = 0; x < to.width; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let at = start * rowLength + x * 3;
      for (let step = 0; step < values.length; step++, at += rowLength) {
        red += narrow[at] * values[step];
        green += narrow[at + 1] * values[step];
        blue += narrow[at + 2] * values[step];
      }
      const out = (y * to.width + x) * 4;
      result[out] = red;
      result[out + 1] = green;
      result[out + 2] = blue;
      result[out + 3] = 255;
    }
  }
  return result;
}
