// The same unsharp mask sharp applies (libvips defaults: flat 1, jagged 2, threshold 2, brighten at most
// 10, darken at most 20, on lightness 0..100), done on 8-bit brightness for use on a canvas.
const L_TO_8BIT = 2.55;
const THRESHOLD = 2 * L_TO_8BIT;
const FLAT_GAIN = 1;
const EDGE_GAIN = 2;
const MAX_BRIGHTEN = 10 * L_TO_8BIT;
const MAX_DARKEN = 20 * L_TO_8BIT;

function gaussianKernel(sigma: number): number[] {
  // Cut where the bell falls under a tenth of its peak, as libvips does.
  const radius = Math.max(1, Math.floor(sigma * Math.sqrt(2 * Math.log(10))));
  const weights = Array.from({ length: radius * 2 + 1 }, (_, index) => Math.exp(-((index - radius) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
}

function blur(source: Float32Array, width: number, height: number, kernel: number[], horizontal: boolean): Float32Array {
  const result = new Float32Array(source.length);
  const radius = (kernel.length - 1) / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let step = -radius; step <= radius; step++) {
        const column = horizontal ? Math.min(width - 1, Math.max(0, x + step)) : x;
        const row = horizontal ? y : Math.min(height - 1, Math.max(0, y + step));
        sum += source[row * width + column] * kernel[step + radius];
      }
      result[y * width + x] = sum;
    }
  }
  return result;
}

// Changes `pixels` (RGBA, 4 bytes per pixel) in place.
export function sharpenRgba(pixels: Uint8ClampedArray, width: number, height: number, sigma: number): void {
  if (sigma <= 0) return;
  const brightness = new Float32Array(width * height);
  for (let index = 0; index < brightness.length; index++) {
    const at = index * 4;
    brightness[index] = 0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2];
  }
  const kernel = gaussianKernel(sigma);
  const blurred = blur(blur(brightness, width, height, kernel, true), width, height, kernel, false);
  for (let index = 0; index < brightness.length; index++) {
    const difference = brightness[index] - blurred[index];
    const size = Math.abs(difference);
    const boosted = size < THRESHOLD ? size * FLAT_GAIN : THRESHOLD * FLAT_GAIN + (size - THRESHOLD) * EDGE_GAIN;
    const change = difference >= 0 ? Math.min(boosted, MAX_BRIGHTEN) : -Math.min(boosted, MAX_DARKEN);
    const at = index * 4;
    pixels[at] += change;
    pixels[at + 1] += change;
    pixels[at + 2] += change;
  }
}
