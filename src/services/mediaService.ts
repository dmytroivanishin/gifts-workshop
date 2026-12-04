import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_PREPARED_PREVIEW_BYTES,
  MAX_PREPARED_THUMBNAIL_BYTES,
  MAX_UPLOAD_FILE_BYTES,
} from "@/utils/uploadLimits";
import { PREVIEW_MAX_PX, THUMBNAIL_MAX_PX } from "@/utils/mediaSizes";
import { BaseError } from "@/common/errors/base";
import { ImageError } from "@/common/errors/image";
import { logger } from "@/modules/logger";
import type { ProcessedImageResult } from "@/interfaces/storage";
import { IMediaRepository, IPostRepository, MediaQueryOptions } from "@/interfaces/repositories";
import { IMediaService, type PreparedUpload } from "@/interfaces/services";
import { Media, PaginatedResult } from "@/types";
import { randomUUID, createHash } from "crypto";
import { paginate } from "./pagination";
import { ConflictError } from "@/common/errors/conflict";
import { ClientAbortedError } from "@/common/errors/clientAborted";
import { storageService } from "@/modules/storage/StorageService";
import { generateMediaName } from "@/utils/mediaName";
import { abortedUploadError } from "@/utils/uploadAbort";
import { revalidateTag } from "next/cache";
import { NotFoundError } from "@/common/errors/notFound";
import type { RotateDirection } from "@/utils/jpegOrientation";

const UNIQUE_VIOLATION = "23505";
const CONTENT_HASH_INDEX = "media_content_hash_idx";

// Drizzle wraps the driver error, so the Postgres code can sit on `cause`.
function isContentHashConflict(error: unknown): boolean {
  const candidates = [error, (error as { cause?: unknown } | null)?.cause];
  return candidates.some((candidate) => {
    const pgError = candidate as { code?: string; constraint_name?: string } | null;
    return pgError?.code === UNIQUE_VIOLATION && pgError.constraint_name === CONTENT_HASH_INDEX;
  });
}

function duplicateMediaError(existing: Media): ConflictError {
  return new ConflictError(
    `This file's content is identical to an existing image, "${existing.displayName}".`,
    "DUPLICATE_MEDIA",
    [
      { field: "existingMediaId", message: existing.id },
      { field: "existingMediaName", message: existing.displayName },
    ]
  );
}

// A refused file is expected (warn); anything else is a fault on our side (error), with the step it happened in.
function logUploadFailure(error: unknown, stage: string, fileInfo: { fileName: string; fileSize: number }): void {
  if (error instanceof BaseError && error.statusCode < 500) {
    logger.warn("Upload refused", { code: "UPLOAD_REJECTED", reason: error.errorCode, detail: error.message, stage, ...fileInfo });
    return;
  }
  logger.error("Upload failed. Nothing was left stored.", {
    code: "UPLOAD_FAILED",
    stage,
    ...fileInfo,
    reason: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
}

export class MediaService implements IMediaService {
  constructor(
    private mediaRepo: IMediaRepository,
    private postRepo: IPostRepository
  ) { }

  async getAllMedia(options?: MediaQueryOptions): Promise<PaginatedResult<Media>> {
    // Same "no page/limit args = everything" convention as tagService/categoryService: the
    // admin media library has never been paginated (it loads the whole list), only `search` and
    // `unused` narrow it. A caller that does pass page/limit still gets real pagination.
    if (options?.page || options?.limit) {
      const page = options.page || 1;
      const limit = options.limit || 20;

      const mediaList = await this.mediaRepo.getAll({
        page,
        limit: limit + 1,
        offset: (page - 1) * limit,
        search: options.search,
        unused: options.unused,
      });

      return paginate(mediaList, { page, limit });
    }

    const mediaList = await this.mediaRepo.getAll({ search: options?.search, unused: options?.unused });
    return paginate(mediaList, { page: 1, limit: mediaList.length });
  }

  async uploadAndSaveMedia(
    buffer: Buffer,
    _mimeType: string,
    userId: string,
    contentHash?: string,
    signal?: AbortSignal
  ): Promise<Media> {
    // _mimeType is kept for the interface contract; StorageService now derives the real format
    // from the decoded bytes instead of trusting the client-declared type (CP-6 hardening).
    // contentHash is optional so this method still works for any caller that doesn't already have
    // one computed (uploadMedia below always passes it, to avoid hashing the buffer twice).
    const processed = await storageService.uploadImage(buffer, signal);
    return this.saveStored(processed, userId, contentHash ?? createHash("sha256").update(buffer).digest("hex"), signal);
  }

  // The row for two files that are already on disk. If no row gets written, the files go.
  private async saveStored(processed: ProcessedImageResult, userId: string, contentHash: string, signal?: AbortSignal): Promise<Media> {
    if (signal?.aborted) {
      // The client left after the files were stored: they go, and no row is written for them.
      await storageService.deleteImage(processed.originalUrl, processed.thumbnailUrl);
      throw new ClientAbortedError("before-save");
    }

    const media: Media = {
      id: randomUUID(),
      displayName: processed.displayName,
      thumbnailUrl: processed.thumbnailUrl,
      originalUrl: processed.originalUrl,
      width: processed.width,
      height: processed.height,
      orientation: processed.orientation,
      userId: userId,
      contentHash,
    };

    try {
      return await this.mediaRepo.save(media);
    } catch (error) {
      // The two objects are already in the bucket; without a row nothing would ever point at them again.
      await storageService.deleteImage(processed.originalUrl, processed.thumbnailUrl);
      // Two simultaneous uploads of one file both pass the check in uploadMedia; the unique index
      // lets only one row in, and the loser gets the same answer as a sequential duplicate.
      if (isContentHashConflict(error)) {
        const existing = await this.mediaRepo.findByContentHash(media.contentHash);
        if (existing) throw duplicateMediaError(existing);
      }
      throw error;
    }
  }

  // `signal` aborts when the client disconnects. Whatever was stored for this upload is removed before
  // ClientAbortedError is thrown: files and row either both exist or neither does.
  async uploadMedia(file: File, userId: string, signal?: AbortSignal): Promise<Media> {
    // An empty type (some Android file pickers do not report one for HEIC) is let through: the real
    // gate is sharp decoding the bytes in StorageService, so a missing type is not a reason to refuse.
    if (file.type !== "" && !ALLOWED_UPLOAD_MIME_TYPES.includes(file.type)) {
      throw new ConflictError(
        `Unsupported file type for ${file.name} (${file.type}). Allowed: JPG, PNG, GIF, WebP, HEIC, AVIF.`,
        "VALIDATION_ERROR"
      );
    }
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      throw new ConflictError(`File ${file.name} is too large.`, "FILE_TOO_LARGE");
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const fileInfo = { fileName: file.name, fileSize: file.size };
    if (signal?.aborted) throw abortedUploadError("before-processing", fileInfo);

    // CP-50 point 4: hash the raw bytes before any resizing, and check for a match before doing
    // the (much more expensive) resize/storage-write work in uploadAndSaveMedia — a duplicate is
    // rejected without ever touching sharp or the media folder. A hard block (409), not a soft warning, per
    // the owner's explicit decision: the error names the existing match so the client can offer
    // to find it (the admin media page's search), rather than the admin guessing.
    const contentHash = createHash("sha256").update(buffer).digest("hex");
    const existing = await this.mediaRepo.findByContentHash(contentHash);
    if (existing) {
      throw duplicateMediaError(existing);
    }

    let media: Media;
    try {
      media = await this.uploadAndSaveMedia(buffer, file.type, userId, contentHash, signal);
    } catch (error) {
      if (error instanceof ClientAbortedError) throw abortedUploadError(error.stage, fileInfo);
      // The storage layer may report the same abort as a write timeout; the signal is the real reason.
      if (signal?.aborted) throw abortedUploadError("storing", fileInfo);
      throw error;
    }

    await this.discardIfAborted(media, fileInfo, signal);
    return media;
  }

  // Saved, but the client left before the answer could be sent: the row and its files go together.
  // Row first, as deleteMedia does: a crash in between leaves files with no row, which reconcile finds.
  private async discardIfAborted(media: Media, fileInfo: { fileName: string; fileSize: number }, signal?: AbortSignal): Promise<void> {
    if (!signal?.aborted) return;
    const storedUrls = [media.originalUrl, media.thumbnailUrl];
    await this.mediaRepo.delete(media.id);
    await storageService.deleteImage(media.originalUrl, media.thumbnailUrl);
    throw abortedUploadError("after-save", { ...fileInfo, rowId: media.id, storedUrls });
  }

  // v2: both copies arrive already resized, so they are only checked and stored. Same guarantees as
  // uploadMedia: files and row both exist or neither does. `contentHash` is the sha256 of the original
  // photo, the same value v1 computes, so duplicates are recognised across both.
  async uploadPreparedMedia(upload: PreparedUpload, userId: string, signal?: AbortSignal): Promise<Media> {
    const { preview, thumbnail, fileName } = upload;
    const fileInfo = { fileName, fileSize: preview.size + thumbnail.size };
    let stage = "checking";
    let media: Media;
    try {
      if (preview.size > MAX_PREPARED_PREVIEW_BYTES || thumbnail.size > MAX_PREPARED_THUMBNAIL_BYTES) {
        throw new ConflictError(`File ${fileName} is too large.`, "FILE_TOO_LARGE");
      }
      const previewBuffer = Buffer.from(await preview.arrayBuffer());
      const thumbnailBuffer = Buffer.from(await thumbnail.arrayBuffer());
      if (signal?.aborted) throw new ClientAbortedError("before-processing");

      // Without the original's hash the preview is hashed, so a repeat from the same browser is still caught.
      const contentHash = upload.contentHash ?? createHash("sha256").update(previewBuffer).digest("hex");
      const existing = await this.mediaRepo.findByContentHash(contentHash);
      if (existing) throw duplicateMediaError(existing);

      const size = await storageService.inspectPrepared(previewBuffer, PREVIEW_MAX_PX, "preview");
      const small = await storageService.inspectPrepared(thumbnailBuffer, THUMBNAIL_MAX_PX, "thumbnail");
      // One pixel of rounding is normal when a side is scaled down; more means two different pictures.
      if (small.width > size.width || Math.abs((small.width * size.height) / size.width - small.height) > 1.5) {
        throw new ImageError("IMAGE_PROCESSING_FAILED", "The thumbnail does not match the picture.", [
          { field: "thumbnail", message: `${small.width}x${small.height} against ${size.width}x${size.height}` },
        ]);
      }

      stage = "writing-files";
      const stored = await storageService.storePrepared(previewBuffer, thumbnailBuffer, size, signal);
      stage = "saving-row";
      media = await this.saveStored(stored, userId, contentHash, signal);
    } catch (error) {
      if (error instanceof ClientAbortedError) throw abortedUploadError(error.stage, fileInfo);
      if (signal?.aborted) throw abortedUploadError("storing", fileInfo);
      logUploadFailure(error, stage, fileInfo);
      throw error;
    }

    await this.discardIfAborted(media, fileInfo, signal);
    return media;
  }

  async getMediaById(id: string): Promise<Media | undefined> {
    return this.mediaRepo.getById(id);
  }

  // Lets the admin page ask "does this exact file already exist?" before uploading it.
  async findByContentHash(hash: string): Promise<Media | undefined> {
    return this.mediaRepo.findByContentHash(hash);
  }

  async saveMedia(body: Omit<Media, "id" | "userId" | "displayName" | "contentHash"> & { id?: string; userId?: string }): Promise<Media> {
    const id = body.id || randomUUID();
    const media: Media = {
      id,
      // This JSON path never runs through StorageService (it exists for externally hosted
      // URLs), so there's no upload-time display name to carry over — generate one directly.
      displayName: generateMediaName(),
      thumbnailUrl: body.thumbnailUrl || body.originalUrl,
      originalUrl: body.originalUrl,
      width: body.width,
      height: body.height,
      orientation: body.orientation,
      // Route-level withAdminAuth() already guarantees an authenticated admin before this runs.
      userId: body.userId!,
      // No uploaded bytes to hash here (an externally hosted URL, never fetched server-side) —
      // a random placeholder satisfies the NOT NULL column without ever colliding with a real
      // upload's sha256 digest.
      contentHash: createHash("sha256").update(randomUUID()).digest("hex"),
    };
    return this.mediaRepo.save(media);
  }

  async deleteMedia(id: string): Promise<boolean> {
    const posterCount = await this.postRepo.countByPoster(id);
    if (posterCount > 0) {
      throw new ConflictError("Cannot delete media because it is used in a post.", "MEDIA_IN_USE");
    }

    const galleryCount = await this.postRepo.countGalleryUsage(id);
    if (galleryCount > 0) {
      throw new ConflictError("Cannot delete media because it is used in a post.", "MEDIA_IN_USE");
    }

    await this.postRepo.releaseArchivedPosters([id]);
    const media = await this.mediaRepo.getById(id);
    const deleted = await this.mediaRepo.delete(id);

    if (deleted && media) {
      await storageService.deleteImage(media.originalUrl, media.thumbnailUrl);
    }

    return deleted;
  }

  // Turns an image by 90 degrees without recompressing it. New files are written first, then the row is
  // moved to them, then the old files go: at every point the row points at files that exist.
  async rotateMedia(id: string, direction: RotateDirection): Promise<Media> {
    const media = await this.mediaRepo.getById(id);
    if (!media) throw new NotFoundError("Media not found");

    const files = await storageService.rotateImage(media.originalUrl, media.thumbnailUrl, media.displayName, direction);
    // The sides swap with every quarter turn.
    const width = media.height;
    const height = media.width;
    let updated: Media | undefined;
    try {
      updated = await this.mediaRepo.replaceFiles(id, media.originalUrl, {
        ...files,
        width,
        height,
        orientation: width >= height ? "Landscape" : "Portrait",
      });
      // Another request changed or removed the row in between.
      if (!updated) throw new ConflictError("The image was changed meanwhile. Try again.", "MEDIA_CHANGED");
    } catch (error) {
      await storageService.deleteImage(files.originalUrl, files.thumbnailUrl);
      throw error;
    }

    await this.postRepo.resetMediaPosition(id);
    await storageService.deleteImage(media.originalUrl, media.thumbnailUrl);
    // Cached posts carry the old file addresses.
    revalidateTag("posts", { expire: 0 });
    return updated;
  }

  async bulkDeleteMedia(ids: string[]): Promise<{ deleted: string[]; blocked: { id: string; reason: string }[] }> {
    const uniqueIds = [...new Set(ids)];

    // One batched check across every requested id (findUsedMediaIds), instead of the two
    // per-id checks deleteMedia() above runs in a loop — the same in-use protection, just
    // evaluated once for the whole request. An id already deleted/never existed ends up neither
    // deleted nor blocked below; the caller only needs to know what did and didn't happen.
    const usedIds = await this.postRepo.findUsedMediaIds(uniqueIds);
    const blocked = uniqueIds
      .filter((id) => usedIds.has(id))
      .map((id) => ({ id, reason: "MEDIA_IN_USE" }));
    const candidateIds = uniqueIds.filter((id) => !usedIds.has(id));

    if (candidateIds.length === 0) {
      return { deleted: [], blocked };
    }

    await this.postRepo.releaseArchivedPosters(candidateIds);
    // Object URLs are needed to clean up the stored files, so fetch the rows before deleting them.
    const mediaRows = await this.mediaRepo.getByIds(candidateIds);
    const deleted = await this.mediaRepo.deleteMany(candidateIds);
    const deletedSet = new Set(deleted);

    const rowsToPurge = mediaRows.filter((media) => deletedSet.has(media.id));
    if (rowsToPurge.length > 0) {
      await storageService.deleteImages(
        rowsToPurge.map((media) => ({ originalUrl: media.originalUrl, thumbnailUrl: media.thumbnailUrl }))
      );
    }

    return { deleted, blocked };
  }
}
