import sharp, { type Metadata } from 'sharp';
import { generateMediaName, generateStorageSuffix } from "@/utils/mediaName";
import { logger } from "@/modules/logger";
import { createConcurrencyLimit } from "@/utils/concurrencyLimit";
import { createDeadline } from "@/utils/deadline";
import { ValidationError } from "@/common/errors/validation";
import { ClientAbortedError } from "@/common/errors/clientAborted";
import { ImageError, type ImageErrorCode } from "@/common/errors/image";
import {
  MAX_INPUT_PIXELS,
  PREVIEW_JPEG_QUALITY,
  PREVIEW_MAX_PX,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_MAX_PX,
  THUMBNAIL_SHARPEN_SIGMA,
} from "@/utils/mediaSizes";
import { LocalFolderStorage } from "@/modules/storage/localFolderStorage";
import { rotateJpeg, type RotateDirection } from "@/utils/jpegOrientation";
import type { ProcessedImageResult } from "@/interfaces/storage";
import { mediaFolderRoot, mediaPublicBaseUrl } from "@/modules/storage/mediaFolder";

// Media files live in a folder on disk, served by Caddy under S3_PUBLIC_URL. Stored URLs keep the shape
// <S3_PUBLIC_URL>/<bucket>/<key>, so the stored paths stay stable.
// Created on first use, not at import: the build imports this module without the runtime env vars.
let storage: LocalFolderStorage | undefined;
function mediaStorage(): LocalFolderStorage {
  storage ??= new LocalFolderStorage(mediaFolderRoot());
  return storage;
}
const publicBaseUrl = mediaPublicBaseUrl;

// A write that takes longer than this is abandoned: a stalled disk must not hold an upload (and its memory) forever.
const WRITE_TIMEOUT_MS = 30_000;

// At most two images are decoded at once. A 40 MP photo takes roughly 160 MB as a raw bitmap, so the
// number of parallel decodes sets the peak memory of the process; extra uploads wait their turn.
const runSharpJob = createConcurrencyLimit(2);

// Formats sharp can decode for this pipeline. "heif" covers both HEIC (iPhone) and AVIF.
const ACCEPTED_INPUT_FORMATS: ReadonlySet<string> = new Set(["jpeg", "png", "gif", "webp", "heif"]);
const WHITE_BACKGROUND = { r: 255, g: 255, b: 255 } as const;

export interface ImageSize {
  width: number;
  height: number;
}

export class StorageService {
  /**
   * Processes and stores an image in the media folder (original and thumbnail).
   */
  // `signal` aborts when the client disconnects. Every write stops with it, and whatever this method has
  // already stored is removed before the error leaves it.
  async uploadImage(buffer: Buffer, signal?: AbortSignal): Promise<ProcessedImageResult> {
    // The client-declared MIME type and the filename extension are both fully spoofable; the only
    // trustworthy signal is the format sharp actually decodes from the bytes. An unsupported or
    // undecodable file is a clean 400 (ValidationError), not a 500 from inside sharp's resize/encode
    // step. The accepted INPUT formats are the ones sharp decodes (HEIC and AVIF both report as "heif");
    // the OUTPUT is always JPEG regardless of the input (below) — one content type, one extension.
    // Transparency is flattened onto white explicitly before encoding, since JPEG has no alpha channel
    // and sharp would otherwise turn transparent pixels black.
    let format: string | undefined;
    let inputPixels = 0;
    try {
      const inputMetadata = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
      format = inputMetadata.format;
      inputPixels = (inputMetadata.width ?? 0) * (inputMetadata.height ?? 0);
    } catch {
      // sharp throws when it cannot even parse a header (not an image at all), rather than
      // returning metadata with no format
    }
    if (!format || !ACCEPTED_INPUT_FORMATS.has(format)) {
      throw new ValidationError("Unsupported image format. Allowed: JPG, PNG, GIF, WebP, HEIC, AVIF.", [
        { field: "file", message: `Detected format: ${format ?? "unknown"}` },
      ]);
    }
    if (inputPixels > MAX_INPUT_PIXELS) {
      throw new ValidationError("Image is too large in pixels.", [
        { field: "file", message: `At most ${MAX_INPUT_PIXELS / 1_000_000} megapixels are allowed.` },
      ]);
    }
    // Process Preview (Max PREVIEW_MAX_PX x PREVIEW_MAX_PX)
    // autoOrient applies the camera's "turn me" note to the pixels: the note itself is not kept on re-encode.
    const originalPipeline = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .autoOrient()
      .resize({
        width: PREVIEW_MAX_PX,
        height: PREVIEW_MAX_PX,
        fit: 'inside', // Preserves aspect ratio, scales down if larger
        withoutEnlargement: true // Doesn't scale up if smaller than the max
      })
      .flatten({ background: WHITE_BACKGROUND })
      .jpeg({ quality: PREVIEW_JPEG_QUALITY, progressive: true });

    // Process Thumbnail (Max THUMBNAIL_MAX_PX x THUMBNAIL_MAX_PX)
    const thumbnailResize = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .autoOrient()
      .resize({
        width: THUMBNAIL_MAX_PX,
        height: THUMBNAIL_MAX_PX,
        fit: 'inside',
        withoutEnlargement: true
      })
      .flatten({ background: WHITE_BACKGROUND });
    // Light unsharp mask after downscaling: small thumbnails look soft on high-density screens otherwise.
    // 0 switches it off (sharp itself refuses a zero radius).
    const thumbnailPipeline = (THUMBNAIL_SHARPEN_SIGMA > 0 ? thumbnailResize.sharpen({ sigma: THUMBNAIL_SHARPEN_SIGMA }) : thumbnailResize)
      .jpeg({ quality: THUMBNAIL_JPEG_QUALITY, progressive: true });

    // Only the decode-and-encode step holds whole bitmaps in memory, so it is the part that takes a slot.
    // The write to the media folder below is disk I/O and does not wait behind it.
    const { originalBuffer, thumbnailBuffer, finalWidth, finalHeight } = await runSharpJob(async () => {
      const resizedOriginal = await originalPipeline.toBuffer();
      const resizedThumbnail = await thumbnailPipeline.toBuffer();
      const processedMetadata = await sharp(resizedOriginal).metadata();
      return {
        originalBuffer: resizedOriginal,
        thumbnailBuffer: resizedThumbnail,
        finalWidth: processedMetadata.width || 0,
        finalHeight: processedMetadata.height || 0,
      };
    });
    return this.writePair(originalBuffer, thumbnailBuffer, finalWidth, finalHeight, signal);
  }

  /**
   * Checks a copy the browser has already resized. Only the header is read: nothing is decoded, so no
   * bitmap is ever held in memory.
   */
  async inspectPrepared(buffer: Buffer, maxSide: number, field: "preview" | "thumbnail"): Promise<ImageSize> {
    const refuse = (code: ImageErrorCode, reason: string): ImageError => new ImageError(code, reason, [{ field, message: reason }]);
    let metadata: Metadata;
    try {
      metadata = await sharp(buffer).metadata();
    } catch {
      throw refuse("IMAGE_UNREADABLE", "The file is not a readable image.");
    }
    if (metadata.format !== "jpeg") throw refuse("UNSUPPORTED_IMAGE_FORMAT", `Expected JPG, got ${metadata.format ?? "unknown"}.`);
    const { width, height } = metadata;
    // A JPEG ends with the FF D9 marker; without it the file was cut short, which the header cannot show.
    if (!width || !height || buffer.at(-2) !== 0xff || buffer.at(-1) !== 0xd9) {
      throw refuse("IMAGE_UNREADABLE", "The image is incomplete.");
    }
    if (Math.max(width, height) > maxSide) {
      throw refuse("IMAGE_TOO_MANY_PIXELS", `The long side may be at most ${maxSide} px, got ${Math.max(width, height)}.`);
    }
    // Rotation, width and height are stored as the pixels are, so a prepared file may not ask to be turned.
    if (metadata.orientation && metadata.orientation !== 1) {
      throw refuse("IMAGE_PROCESSING_FAILED", "The picture was not turned upright before sending.");
    }
    return { width, height };
  }

  // Stores two copies that need no processing.
  async storePrepared(preview: Buffer, thumbnail: Buffer, size: ImageSize, signal?: AbortSignal): Promise<ProcessedImageResult> {
    return this.writePair(preview, thumbnail, size.width, size.height, signal);
  }

  // `signal` aborts when the client disconnects. Both files end up stored, or neither.
  private async writePair(
    originalBuffer: Buffer,
    thumbnailBuffer: Buffer,
    finalWidth: number,
    finalHeight: number,
    signal?: AbortSignal
  ): Promise<ProcessedImageResult> {
    const ext = '.jpg';

    // <display-name>-<timestamp>-<suffix>/preview.jpg and .../thumb.jpg — grouped per upload,
    // with standard file names inside. The display name (not the original filename, which could
    // be anything, including non-Latin text that a plain ASCII sanitizer would reduce to nothing
    // useful) is persisted as-is on the media row (media.displayName) and is the admin media
    // grid's readable label; the timestamp plus the random suffix are only a collision-safety
    // margin and are never shown anywhere.
    const displayName = generateMediaName();
    const folderName = `${displayName}-${Date.now()}-${generateStorageSuffix()}`;
    const uniqueOriginalName = `${folderName}/preview${ext}`;
    const uniqueThumbnailName = `${folderName}/thumb${ext}`;

    const orientation = finalWidth >= finalHeight ? 'Landscape' : 'Portrait';

    // Write both files to the media folder. They share one time limit, and stop early if the client leaves.
    if (signal?.aborted) throw new ClientAbortedError("storing");
    const deadline = createDeadline(WRITE_TIMEOUT_MS, signal);
    try {
      await mediaStorage().ensureReady();
      await mediaStorage().put(uniqueOriginalName, originalBuffer, { signal: deadline.signal });

      try {
        if (signal?.aborted) throw new ClientAbortedError("storing");
        await mediaStorage().put(uniqueThumbnailName, thumbnailBuffer, { signal: deadline.signal });
      } catch (error) {
        // Without this the preview stays on disk with no row pointing at it. Covers a client that left
        // between the two writes, and a write that failed for any other reason.
        await this.removeKeys([uniqueOriginalName]);
        throw error;
      }
    } finally {
      deadline.clear();
    }

    return {
      originalUrl: `${publicBaseUrl()}/${uniqueOriginalName}`,
      thumbnailUrl: `${publicBaseUrl()}/${uniqueThumbnailName}`,
      displayName,
      width: finalWidth,
      height: finalHeight,
      orientation
    };
  }

  // Writes turned copies of a stored image under new names, so no browser keeps showing the old picture
  // from its cache. The old files stay: the caller removes them once the row points at the new ones.
  async rotateImage(
    originalUrl: string,
    thumbnailUrl: string,
    displayName: string,
    direction: RotateDirection
  ): Promise<{ originalUrl: string; thumbnailUrl: string }> {
    const prefix = `${publicBaseUrl()}/`;
    if (!originalUrl.startsWith(prefix) || !thumbnailUrl.startsWith(prefix)) {
      throw new ValidationError("Only images stored here can be rotated.", [{ field: "id", message: "external image" }]);
    }
    const folderName = `${displayName}-${Date.now()}-${generateStorageSuffix()}`;
    const files = [
      { from: originalUrl.slice(prefix.length), to: `${folderName}/preview.jpg` },
      { from: thumbnailUrl.slice(prefix.length), to: `${folderName}/thumb.jpg` },
    ];
    const deadline = createDeadline(WRITE_TIMEOUT_MS);
    try {
      await mediaStorage().ensureReady();
      for (const file of files) {
        const turned = rotateJpeg(await mediaStorage().get(file.from), direction);
        await mediaStorage().put(file.to, turned, { signal: deadline.signal });
      }
    } catch (error) {
      await this.removeKeys(files.map((file) => file.to));
      throw error;
    } finally {
      deadline.clear();
    }
    return { originalUrl: `${prefix}${files[0].to}`, thumbnailUrl: `${prefix}${files[1].to}` };
  }

  // Best-effort removal of keys; a failure is logged, not thrown, so the caller's original error wins.
  private async removeKeys(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      const result = await mediaStorage().remove(keys);
      for (const failure of result.failed) {
        logger.error("Failed to remove media file", { code: "MEDIA_DELETE_FAILED", key: failure.key, reason: failure.reason });
      }
    } catch (error) {
      logger.error("Failed to remove media files", { code: "MEDIA_DELETE_FAILED", keys, error });
    }
  }

  /**
   * Removes the original and thumbnail objects for a deleted media row. Best-effort: a media row
   * can also hold an externally hosted URL (saveMedia accepts those), so anything outside our own
   * the public base URL is left alone, and a storage failure is logged rather than thrown (the DB row is
   * already gone by the time this runs, so there is nothing left to roll back).
   */
  async deleteImage(originalUrl: string, thumbnailUrl: string): Promise<void> {
    const prefix = `${publicBaseUrl()}/`;
    const keys = [originalUrl, thumbnailUrl]
      .filter((url): url is string => !!url && url.startsWith(prefix))
      .map((url) => url.slice(prefix.length));

    await this.removeKeys([...new Set(keys)]);
  }

  /**
   * Bulk-delete counterpart to deleteImage: collects every key first and removes them in one call.
   * Best-effort, same as deleteImage — the DB rows are already gone by the time this runs, so a
   * failure is logged, not thrown.
   */
  async deleteImages(items: { originalUrl: string; thumbnailUrl: string }[]): Promise<void> {
    const prefix = `${publicBaseUrl()}/`;
    const keys = new Set<string>();
    for (const { originalUrl, thumbnailUrl } of items) {
      for (const url of [originalUrl, thumbnailUrl]) {
        if (url && url.startsWith(prefix)) keys.add(url.slice(prefix.length));
      }
    }
    await this.removeKeys([...keys]);
  }
}

export const storageService = new StorageService();
