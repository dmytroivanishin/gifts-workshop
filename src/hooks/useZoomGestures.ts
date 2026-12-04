"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DOUBLE_TAP_SCALE, RESTING_ZOOM, clampZoom, zoomAbout, type Point, type ZoomState } from "@/utils/zoomMath";

const TAP_SLOP_PX = 10;
const DOUBLE_TAP_MS = 300;
const SWIPE_PX = 50;
// How far the picture follows a finger while swiping to the next one.
const SWIPE_FOLLOW = 0.2;

interface Options {
  isActive: boolean;
  onSwipeNext: () => void;
  onSwipePrevious: () => void;
  onBackdropClick: () => void;
}

interface Gesture {
  // Where the fingers were, and how the picture stood, when their number last changed.
  zoom: ZoomState;
  middle: Point;
  distance: number;
}

export interface ZoomGestures {
  zoom: ZoomState;
  swipeOffset: number;
  isTouching: boolean;
  reset: () => void;
  viewRef: (node: HTMLDivElement | null) => void;
  imageRef: (node: HTMLImageElement | null) => void;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onClick: () => void;
  };
}

// Pinch, double tap, drag and mouse wheel zoom, plus the swipe between pictures while not zoomed.
export function useZoomGestures({ isActive, onSwipeNext, onSwipePrevious, onBackdropClick }: Options): ZoomGestures {
  const [zoom, setZoom] = useState<ZoomState>(RESTING_ZOOM);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [isTouching, setIsTouching] = useState(false);
  const [view, setView] = useState<HTMLDivElement | null>(null);

  const zoomRef = useRef<ZoomState>(RESTING_ZOOM);
  const image = useRef<HTMLImageElement | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture>({ zoom: RESTING_ZOOM, middle: { x: 0, y: 0 }, distance: 0 });
  const press = useRef({ start: { x: 0, y: 0 }, onImage: false, moved: false, wasPinch: false });
  const lastTap = useRef<{ time: number; point: Point } | null>(null);

  const apply = useCallback((next: ZoomState): void => {
    const picture = image.current;
    const bounded =
      picture && view
        ? clampZoom(next, { width: picture.offsetWidth, height: picture.offsetHeight }, { width: view.clientWidth, height: view.clientHeight })
        : RESTING_ZOOM;
    zoomRef.current = bounded;
    setZoom(bounded);
  }, [view]);

  const reset = useCallback((): void => {
    zoomRef.current = RESTING_ZOOM;
    pointers.current.clear();
    setZoom(RESTING_ZOOM);
    setSwipeOffset(0);
    setIsTouching(false);
  }, []);

  const fromMiddle = useCallback((client: Point): Point => {
    const box = view?.getBoundingClientRect();
    return box ? { x: client.x - box.left - box.width / 2, y: client.y - box.top - box.height / 2 } : { x: 0, y: 0 };
  }, [view]);

  const startGesture = (): void => {
    const [first, second] = Array.from(pointers.current.values());
    if (!first) return;
    gesture.current = {
      zoom: zoomRef.current,
      middle: second ? { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } : first,
      distance: second ? Math.hypot(first.x - second.x, first.y - second.y) : 0,
    };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = fromMiddle({ x: event.clientX, y: event.clientY });
    if (pointers.current.size === 0) {
      press.current = { start: point, onImage: event.target === image.current, moved: false, wasPinch: false };
    } else {
      press.current.wasPinch = true;
    }
    pointers.current.set(event.pointerId, point);
    setIsTouching(true);
    startGesture();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!pointers.current.has(event.pointerId)) return;
    const point = fromMiddle({ x: event.clientX, y: event.clientY });
    pointers.current.set(event.pointerId, point);
    const { start } = press.current;
    if (Math.hypot(point.x - start.x, point.y - start.y) > TAP_SLOP_PX) press.current.moved = true;

    const [first, second] = Array.from(pointers.current.values());
    const from = gesture.current;
    if (second) {
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (from.distance > 0) apply(zoomAbout(from.zoom, from.middle, middle, from.zoom.scale * (distance / from.distance)));
      return;
    }
    if (from.zoom.scale > 1) {
      apply({ scale: from.zoom.scale, x: from.zoom.x + point.x - from.middle.x, y: from.zoom.y + point.y - from.middle.y });
    } else if (!press.current.wasPinch) {
      setSwipeOffset((point.x - start.x) * SWIPE_FOLLOW);
    }
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size > 0) {
      // One finger of a pinch lifted: the other carries on as a drag from here.
      startGesture();
      return;
    }
    setIsTouching(false);
    setSwipeOffset(0);
    if (cancelled || press.current.wasPinch) return;

    const point = fromMiddle({ x: event.clientX, y: event.clientY });
    const { start, moved, onImage } = press.current;
    if (moved) {
      const across = point.x - start.x;
      if (zoomRef.current.scale === 1 && Math.abs(across) > SWIPE_PX && Math.abs(across) > Math.abs(point.y - start.y)) {
        if (across < 0) onSwipeNext();
        else onSwipePrevious();
      }
      return;
    }
    if (!onImage) return;
    const previous = lastTap.current;
    const isDouble =
      previous !== null &&
      event.timeStamp - previous.time < DOUBLE_TAP_MS &&
      Math.hypot(point.x - previous.point.x, point.y - previous.point.y) < TAP_SLOP_PX * 3;
    lastTap.current = isDouble ? null : { time: event.timeStamp, point };
    if (isDouble) {
      apply(zoomRef.current.scale > 1 ? RESTING_ZOOM : zoomAbout(RESTING_ZOOM, point, point, DOUBLE_TAP_SCALE));
    }
  };

  // Wheel and trackpad pinch. Not a React handler: stopping the page from zooming needs a non-passive listener.
  useEffect(() => {
    if (!isActive || !view) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const speed = event.ctrlKey ? 0.01 : 0.002;
      const point = fromMiddle({ x: event.clientX, y: event.clientY });
      apply(zoomAbout(zoomRef.current, point, point, zoomRef.current.scale * Math.exp(-event.deltaY * speed)));
    };
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, [isActive, view, apply, fromMiddle]);

  const imageRef = useCallback((node: HTMLImageElement | null): void => {
    image.current = node;
  }, []);

  return {
    zoom,
    swipeOffset,
    isTouching,
    reset,
    viewRef: setView,
    imageRef,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event) => finish(event, false),
      onPointerCancel: (event) => finish(event, true),
      // A click that began on the picture, or ended a drag, must not close the viewer.
      onClick: () => {
        if (!press.current.onImage && !press.current.moved && !press.current.wasPinch) onBackdropClick();
      },
    },
  };
}
