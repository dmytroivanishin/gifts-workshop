// Browser only: makes the preview and the thumbnail from a JPG or PNG before upload. Every failure is an
// ImageError, the same shape and codes the server answers with, so the admin page treats both alike.
import { ImageError, type ImageErrorCode } from "@/common/errors/image";
import { fitInside, sourceFormat, type Size } from "@/utils/imageFit";
import { sharpenRgba } from "@/utils/sharpen";
import { resampleRgba } from "@/utils/resample";
import {
  MAX_INPUT_PIXELS,
  PREVIEW_JPEG_QUALITY,
  PREVIEW_MAX_PX,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_MAX_PX,
  THUMBNAIL_SHARPEN_SIGMA,
} from "@/utils/mediaSizes";

export interface PreparedImage {
  preview: Blob;
  thumbnail: Blob;
}

function refusal(code: ImageErrorCode, reason: string): ImageError {
  return new ImageError(code, reason, [{ field: "file", message: reason }]);
}

function createCanvas({ width, height }: Size): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: false });
  if (!context) throw new Error("No drawing context is available.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

// A canvas keeps its pixels until it is resized or collected; zeroing it frees them at once.
function release(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function drawOnWhite(source: ImageBitmap | HTMLCanvasElement, size: Size): HTMLCanvasElement {
  const { canvas, context } = createCanvas(size);
  // Transparent parts become white, as on the server: JPG has no transparency.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(source, 0, 0, size.width, size.height);
  return canvas;
}

// A large picture is first halved by the browser while it stays at least twice the target (cheap, and what
// sharp does too); the last step is the exact Lanczos resize.
function scaleDown(source: ImageBitmap, target: Size): HTMLCanvasElement {
  let size: Size = { width: source.width, height: source.height };
  let current = drawOnWhite(source, size.width >= target.width * 4 ? { width: Math.round(size.width / 2), height: Math.round(size.height / 2) } : size);
  size = { width: current.width, height: current.height };
  while (size.width >= target.width * 4) {
    size = { width: Math.round(size.width / 2), height: Math.round(size.height / 2) };
    const next = drawOnWhite(current, size);
    release(current);
    current = next;
  }
  if (size.width === target.width && size.height === target.height) return current;

  const pixels = current.getContext("2d")!.getImageData(0, 0, size.width, size.height).data;
  release(current);
  const { canvas, context } = createCanvas(target);
  context.putImageData(new ImageData(resampleRgba(pixels, size, target), target.width, target.height), 0, 0);
  return canvas;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob && blob.type === "image/jpeg" ? resolve(blob) : reject(new Error("The picture could not be saved as JPG."))),
      "image/jpeg",
      quality / 100
    );
  });
}

async function render(bitmap: ImageBitmap, maxSide: number, quality: number, sharpenSigma: number): Promise<Blob> {
  const canvas = scaleDown(bitmap, fitInside(bitmap, maxSide));
  try {
    if (sharpenSigma > 0) {
      const context = canvas.getContext("2d")!;
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      sharpenRgba(image.data, canvas.width, canvas.height, sharpenSigma);
      context.putImageData(image, 0, 0);
    }
    return await toJpeg(canvas, quality);
  } finally {
    release(canvas);
  }
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  } catch {
    throw refusal("IMAGE_UNREADABLE", "The file could not be read.");
  }
  if (!sourceFormat(head)) throw refusal("UNSUPPORTED_IMAGE_FORMAT", "Only JPG and PNG are accepted.");

  let bitmap: ImageBitmap;
  try {
    // "from-image" applies the phone's "turn me" note to the pixels.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw refusal("IMAGE_UNREADABLE", "The file is not a readable image.");
  }

  try {
    if (bitmap.width * bitmap.height > MAX_INPUT_PIXELS) {
      throw refusal("IMAGE_TOO_MANY_PIXELS", `At most ${MAX_INPUT_PIXELS / 1_000_000} megapixels are allowed.`);
    }
    const preview = await render(bitmap, PREVIEW_MAX_PX, PREVIEW_JPEG_QUALITY, 0);
    const thumbnail = await render(bitmap, THUMBNAIL_MAX_PX, THUMBNAIL_JPEG_QUALITY, THUMBNAIL_SHARPEN_SIGMA);
    return { preview, thumbnail };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    throw refusal("IMAGE_PROCESSING_FAILED", error instanceof Error ? error.message : String(error));
  } finally {
    bitmap.close();
  }
}
