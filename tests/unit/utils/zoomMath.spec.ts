import { describe, it, expect } from "vitest";
import { MAX_SCALE, RESTING_ZOOM, clampZoom, zoomAbout } from "@/utils/zoomMath";

const image = { width: 300, height: 400 };
const view = { width: 390, height: 800 };

describe("clampZoom", () => {
  it("rests when not enlarged and never exceeds the maximum", () => {
    expect(clampZoom({ scale: 0.5, x: 40, y: 40 }, image, view)).toEqual(RESTING_ZOOM);
    expect(clampZoom({ scale: 99, x: 0, y: 0 }, image, view).scale).toBe(MAX_SCALE);
  });

  it("stops the picture at its own edge, and keeps a side that still fits centred", () => {
    // At 2x: 600 wide in 390 can move 105 each way, 800 tall in 800 cannot move.
    expect(clampZoom({ scale: 2, x: 500, y: -500 }, image, view)).toEqual({ scale: 2, x: 105, y: 0 });
  });
});

describe("zoomAbout", () => {
  it("keeps the touched point under the finger", () => {
    const point = { x: 50, y: -30 };
    const zoomed = zoomAbout(RESTING_ZOOM, point, point, 2);
    expect(zoomed).toEqual({ scale: 2, x: -50, y: 30 });
    expect({ x: zoomed.x + 2 * point.x, y: zoomed.y + 2 * point.y }).toEqual(point);
  });
});
