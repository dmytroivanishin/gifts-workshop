import type { Media, PaginatedResult } from "@/types";
import type { MediaQueryOptions } from "../query";

// The two copies made in the browser, plus what identifies the original photo.
export interface PreparedUpload {
  preview: File;
  thumbnail: File;
  contentHash?: string;
  fileName: string;
}

export interface IMediaService {
  getAllMedia(options?: MediaQueryOptions): Promise<PaginatedResult<Media>>;
  getMediaById(id: string): Promise<Media | undefined>;
  findByContentHash(hash: string): Promise<Media | undefined>;
  saveMedia(body: Omit<Media, "id" | "userId" | "displayName" | "contentHash"> & { id?: string; userId?: string }): Promise<Media>;
  uploadAndSaveMedia(buffer: Buffer, mimeType: string, userId: string, contentHash?: string, signal?: AbortSignal): Promise<Media>;
  uploadMedia(file: File, userId: string, signal?: AbortSignal): Promise<Media>;
  uploadPreparedMedia(upload: PreparedUpload, userId: string, signal?: AbortSignal): Promise<Media>;
  deleteMedia(id: string): Promise<boolean>;
  rotateMedia(id: string, direction: "left" | "right"): Promise<Media>;
  bulkDeleteMedia(ids: string[]): Promise<{ deleted: string[]; blocked: { id: string; reason: string }[] }>;
}
