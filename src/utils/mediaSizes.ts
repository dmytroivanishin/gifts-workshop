// How the two stored copies are made. The server (v1) and the browser (v2) both read this file, so they
// always agree. NEXT_PUBLIC_* is inlined at build time: changing a value needs a new build.
export const PREVIEW_MAX_PX = Number(process.env.NEXT_PUBLIC_MEDIA_PREVIEW_MAX_PX) || 1200;
export const THUMBNAIL_MAX_PX = Number(process.env.NEXT_PUBLIC_MEDIA_THUMBNAIL_MAX_PX) || 500;

// Sharpening of the thumbnail only: the blur radius (sigma) of an unsharp mask. 0 switches it off.
const sharpen = Number(process.env.NEXT_PUBLIC_MEDIA_THUMBNAIL_SHARPEN || 0.5);
export const THUMBNAIL_SHARPEN_SIGMA = Number.isFinite(sharpen) && sharpen >= 0 ? Math.min(sharpen, 10) : 0.5;

export const PREVIEW_JPEG_QUALITY = 80;
export const THUMBNAIL_JPEG_QUALITY = 90;

// A small file can decode into a huge bitmap (a "decompression bomb"): the file size cap does not bound
// the memory needed to decode it. 40 MP is above any phone camera in default mode.
export const MAX_INPUT_PIXELS = 40_000_000;
