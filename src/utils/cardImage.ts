// What the browser needs to choose between the thumbnail and the large copy on a home page card.
const THUMBNAIL_MAX_PX = Number(process.env.NEXT_PUBLIC_MEDIA_THUMBNAIL_MAX_PX) || 500;

// Card width at each layout step of the home grid (container, padding and gaps of HomeClient).
const CARD_WIDTHS: ReadonlyArray<readonly [string, string]> = [
  ["(min-width: 1280px)", "391px"],
  ["(min-width: 1024px)", "305px"],
  ["(min-width: 768px)", "345px"],
  ["(min-width: 640px)", "592px"],
  ["", "(100vw - 48px)"],
];

export interface CardImageSource {
  thumbnailUrl?: string;
  originalUrl?: string;
  width?: number;
  height?: number;
}

export interface SharpSource {
  srcSet: string;
  sizes: string;
}

// Nothing is returned when the large copy has no more pixels than the thumbnail.
export function sharpCardSource({ thumbnailUrl, originalUrl, width, height }: CardImageSource, zoom = 1): SharpSource | undefined {
  if (!thumbnailUrl || !originalUrl || !width || !height) return undefined;
  const thumbnailWidth = Math.round(width * Math.min(1, THUMBNAIL_MAX_PX / Math.max(width, height)));
  if (width <= thumbnailWidth) return undefined;

  // The card is square and the picture covers it: a landscape one is wider than the card, and a crop
  // zoom enlarges it further. The browser needs to hear the width that is really painted.
  const factor = Math.round(Math.max(1, width / height) * Math.max(1, zoom) * 100) / 100;
  const sizes = CARD_WIDTHS.map(([query, card]) => `${query} calc(${card} * ${factor})`.trim()).join(", ");
  return { srcSet: `${thumbnailUrl} ${thumbnailWidth}w, ${originalUrl} ${width}w`, sizes };
}
