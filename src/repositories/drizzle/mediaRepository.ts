import { DrizzleBaseRepository } from "./baseRepository";
import { media, posts, postsToMedia } from "./schema";
import { Media } from "@/types";
import { and, desc, eq, inArray, ne, notExists, or, SQL, sql } from "drizzle-orm";
import { IMediaRepository, MediaQueryOptions } from "@/interfaces/repositories";
import { drizzleDatabase } from "./database";

export class MediaRepository extends DrizzleBaseRepository<Media, Media, MediaQueryOptions> implements IMediaRepository {
  constructor() {
    super(media);
  }

  async populate(item: typeof media.$inferSelect): Promise<Media> {
    return item as Media;
  }

  protected override getOrderBy() {
    return desc(media.createdAt);
  }

  protected override buildFilter(options?: MediaQueryOptions): SQL | undefined {
    return and(
      options?.unused ? this.unusedFilter() : undefined,
      options?.search ? this.searchFilter(options.search) : undefined
    );
  }

  // Media no post holds, as a cover or in a gallery. Archived posts do not count: this is the same rule
  // as the delete protection (postRepository.countByPoster/countGalleryUsage), and the two must agree.
  private unusedFilter(): SQL | undefined {
    const db = drizzleDatabase.getDb();
    const asCover = db
      .select({ one: sql`1` })
      .from(posts)
      .where(and(eq(posts.posterId, media.id), ne(posts.status, "Archived")));
    const inGallery = db
      .select({ one: sql`1` })
      .from(postsToMedia)
      .innerJoin(posts, eq(posts.id, postsToMedia.postId))
      .where(and(eq(postsToMedia.mediaId, media.id), ne(posts.status, "Archived")));
    return and(notExists(asCover), notExists(inGallery));
  }

  private searchFilter(search: string): SQL {
    // Escape ILIKE wildcards so a literal "%"/"_" is matched literally, same convention
    // tagRepository.ts/postRepository.ts's `search` already use. displayName is a plain
    // varchar (not JSONB like tags.name/posts.title), so no "::text" cast is needed here.
    const escapedSearch = search.replace(/[\\%_]/g, "\\$&");
    const pattern = `%${escapedSearch}%`;
    return sql`${media.displayName} ILIKE ${pattern}`;
  }

  async replaceFiles(
    id: string,
    expectedOriginalUrl: string,
    changes: Pick<Media, "originalUrl" | "thumbnailUrl" | "width" | "height" | "orientation">
  ): Promise<Media | undefined> {
    const [record] = await drizzleDatabase.getDb()
      .update(media)
      .set(changes)
      .where(and(eq(media.id, id), eq(media.originalUrl, expectedOriginalUrl)))
      .returning();
    return record ? this.populate(record) : undefined;
  }

  async findByContentHash(hash: string): Promise<Media | undefined> {
    const records = await drizzleDatabase.getDb().select().from(media).where(eq(media.contentHash, hash)).limit(1);
    if (!records.length) return undefined;
    return this.populate(records[0]);
  }

  async findUrlsIn(urls: string[]): Promise<string[]> {
    if (urls.length === 0) return [];
    // Only the two URL columns are read. The URL columns have no index, so each batch scans the table once;
    // at this project's size that is cheap, and a batch of 500 keeps every query small.
    const records = await drizzleDatabase
      .getDb()
      .select({ originalUrl: media.originalUrl, thumbnailUrl: media.thumbnailUrl })
      .from(media)
      .where(or(inArray(media.originalUrl, urls), inArray(media.thumbnailUrl, urls)));
    const wanted = new Set(urls);
    const found: string[] = [];
    for (const record of records) {
      for (const url of [record.originalUrl, record.thumbnailUrl]) {
        if (wanted.has(url)) found.push(url);
      }
    }
    return found;
  }
}

export const mediaRepository = new MediaRepository();
