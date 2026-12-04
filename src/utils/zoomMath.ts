// Geometry of the fullscreen viewer's zoom. Points are measured from the middle of the screen area, and a
// state is applied to the picture as translate(x, y) scale(scale).
export interface Point {
  x: number;
  y: number;
}

export interface ZoomState extends Point {
  scale: number;
}

export interface Box {
  width: number;
  height: number;
}

export const RESTING_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 };
export const MAX_SCALE = 4;
export const DOUBLE_TAP_SCALE = 2.5;

// Keeps the scale within bounds and never lets the picture be dragged further than its own edge.
export function clampZoom({ scale, x, y }: ZoomState, image: Box, view: Box): ZoomState {
  const bounded = Math.min(MAX_SCALE, Math.max(1, scale));
  if (bounded === 1) return RESTING_ZOOM;
  const limit = (size: number, room: number): number => Math.max(0, (size * bounded - room) / 2);
  const within = (value: number, most: number): number => Math.min(most, Math.max(-most, value)) || 0;
  return { scale: bounded, x: within(x, limit(image.width, view.width)), y: within(y, limit(image.height, view.height)) };
}

// The part of the picture that was under `from` ends up under `to` at the new scale.
export function zoomAbout(start: ZoomState, from: Point, to: Point, scale: number): ZoomState {
  const bounded = Math.min(MAX_SCALE, Math.max(1, scale));
  const ratio = bounded / start.scale;
  return { scale: bounded, x: to.x - (from.x - start.x) * ratio, y: to.y - (from.y - start.y) * ratio };
}
