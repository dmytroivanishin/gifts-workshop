"use client";

import { useCallback, useState, type CSSProperties } from "react";
import type { SharpSource } from "@/utils/cardImage";

interface SharpImageLayerProps {
  source: SharpSource;
  width: number;
  height: number;
  className: string;
  style: CSSProperties;
}

// Lies exactly over the thumbnail and appears only once fully loaded: on a slow connection the thumbnail
// stays, and a half-downloaded picture is never shown. If it fails to load, it simply never appears.
export function SharpImageLayer({ source, width, height, className, style }: SharpImageLayerProps): React.JSX.Element {
  const [isLoaded, setIsLoaded] = useState(false);
  // A picture from the browser cache can finish before React listens for the load event.
  const checkLoaded = useCallback((node: HTMLImageElement | null): void => {
    if (node?.complete && node.naturalWidth > 0) setIsLoaded(true);
  }, []);

  return (
    <img
      ref={checkLoaded}
      srcSet={source.srcSet}
      sizes={source.sizes}
      width={width}
      height={height}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      onLoad={() => setIsLoaded(true)}
      className={className}
      style={{ ...style, opacity: isLoaded ? 1 : 0 }}
    />
  );
}
