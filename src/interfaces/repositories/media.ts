import type { Media } from "@/types";
import type { MediaQueryOptions } from "../query";
import type { IBaseRepository } from "./base";

export interface IMediaRepository extends IBaseRepository<Media, Media, MediaQueryOptions> {
  deleteMany(ids: string[]): Promise<string[]>;
  // Points the row at new files, only if it still points at `expectedOriginalUrl`.
  replaceFiles(id: string, expectedOriginalUrl: string, changes: Pick<Media, "originalUrl" | "thumbnailUrl" | "width" | "height" | "orientation">): Promise<Media | undefined>;
  findByContentHash(hash: string): Promise<Media | undefined>;
  // Which of the given URLs some media row uses (as its original or its thumbnail). One query per call.
  findUrlsIn(urls: string[]): Promise<string[]>;
}
