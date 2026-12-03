import { describe, it, expect, vi, beforeEach } from "vitest";

// bulkDeleteMedia calls storageService.deleteImages directly (not through a repo), same pattern
// deleteMedia already uses for storageService.deleteImage — mocked so these tests never touch
// the disk, same convention postVisibility.spec.ts/categoryService.spec.ts already use for an
// imported-not-injected dependency.
vi.mock("@/modules/storage/StorageService", () => ({
  storageService: {
    deleteImages: vi.fn().mockResolvedValue(undefined),
    deleteImage: vi.fn().mockResolvedValue(undefined),
    uploadImage: vi.fn().mockResolvedValue({
      originalUrl: "http://example.com/original.jpg",
      thumbnailUrl: "http://example.com/thumb.jpg",
      displayName: "generatedname",
      width: 100,
      height: 100,
      orientation: "Landscape",
    }),
  },
}));

import { MediaService } from "@/services/mediaService";
import { storageService } from "@/modules/storage/StorageService";
import type { IMediaRepository, IPostRepository } from "@/interfaces/repositories";
import type { Media } from "@/types";

// Hand-rolled repo stubs, same convention as tagService.spec.ts — only the methods each
// describe block actually exercises, no DB involved.
const makeMediaRepo = (mediaList: Media[] = []) =>
  ({
    getAll: vi.fn().mockResolvedValue(mediaList),
    getByIds: vi.fn().mockImplementation((ids: string[]) => Promise.resolve(mediaList.filter((m) => ids.includes(m.id)))),
    deleteMany: vi.fn().mockImplementation((ids: string[]) => Promise.resolve(ids)),
    save: vi.fn().mockImplementation((m: Media) => Promise.resolve(m)),
    findByContentHash: vi.fn().mockResolvedValue(undefined),
  }) as unknown as IMediaRepository;

const makePostRepo = (usedIds: string[] = []) =>
  ({
    findUsedMediaIds: vi.fn().mockResolvedValue(new Set(usedIds)),
    releaseArchivedPosters: vi.fn().mockResolvedValue(undefined),
  }) as unknown as IPostRepository;

const media = (id: string): Media => ({
  id,
  displayName: id,
  thumbnailUrl: `${id}-thumb`,
  originalUrl: `${id}-original`,
  userId: "user-1",
  width: 100,
  height: 100,
  orientation: "Landscape",
  contentHash: `${id}-hash`,
});

describe("MediaService.getAllMedia", () => {
  it("with no args, calls repo.getAll with no pagination fields and returns everything", async () => {
    const items = [media("a"), media("b"), media("c")];
    const repo = makeMediaRepo(items);
    const service = new MediaService(repo, makePostRepo());

    const result = await service.getAllMedia();

    expect(repo.getAll).toHaveBeenCalledWith({ search: undefined });
    expect(result.data).toHaveLength(3);
    expect(result.meta.nextPage).toBeNull();
  });

  it("with page/limit, computes offset and requests limit+1 as the next-page probe", async () => {
    const repo = makeMediaRepo(Array.from({ length: 6 }, (_, i) => media(`m${i}`)));
    const service = new MediaService(repo, makePostRepo());

    await service.getAllMedia({ page: 2, limit: 5 });

    expect(repo.getAll).toHaveBeenCalledWith({ page: 2, limit: 6, offset: 5, search: undefined });
  });

  it("passes search through to the repo in the paginated branch", async () => {
    const repo = makeMediaRepo([media("a")]);
    const service = new MediaService(repo, makePostRepo());

    await service.getAllMedia({ page: 1, limit: 10, search: "wool" });

    expect(repo.getAll).toHaveBeenCalledWith({ page: 1, limit: 11, offset: 0, search: "wool" });
  });

  it("passes search through to the repo in the no-args/everything branch", async () => {
    const repo = makeMediaRepo([media("a")]);
    const service = new MediaService(repo, makePostRepo());

    await service.getAllMedia({ search: "wool" });

    expect(repo.getAll).toHaveBeenCalledWith({ search: "wool" });
  });

  it("passes unused through to the repo in both branches", async () => {
    const repo = makeMediaRepo([media("a")]);
    const service = new MediaService(repo, makePostRepo());

    await service.getAllMedia({ unused: true });
    await service.getAllMedia({ page: 1, limit: 10, unused: true });

    expect(repo.getAll).toHaveBeenNthCalledWith(1, { search: undefined, unused: true });
    expect(repo.getAll).toHaveBeenNthCalledWith(2, { page: 1, limit: 11, offset: 0, search: undefined, unused: true });
  });
});

describe("MediaService.bulkDeleteMedia", () => {
  // storageService is a module-level singleton mock (shared across every test in this file), so
  // its call count needs a reset per test — unlike mediaRepo/postRepo, which makeMediaRepo()/
  // makePostRepo() recreate fresh each time.
  beforeEach(() => {
    vi.mocked(storageService.deleteImages).mockClear();
  });

  it("deletes every id when none are in use, and purges their storage objects in one batch", async () => {
    const items = [media("a"), media("b"), media("c")];
    const mediaRepo = makeMediaRepo(items);
    const postRepo = makePostRepo([]);
    const service = new MediaService(mediaRepo, postRepo);

    const result = await service.bulkDeleteMedia(["a", "b", "c"]);

    expect(result.deleted.sort()).toEqual(["a", "b", "c"]);
    expect(result.blocked).toEqual([]);
    expect(mediaRepo.deleteMany).toHaveBeenCalledWith(["a", "b", "c"]);
    expect(storageService.deleteImages).toHaveBeenCalledWith(
      expect.arrayContaining([{ originalUrl: "a-original", thumbnailUrl: "a-thumb" }])
    );
  });

  it("blocks an id that's in use and still deletes the rest, checked in one batched call", async () => {
    const items = [media("a"), media("b")];
    const mediaRepo = makeMediaRepo(items);
    const postRepo = makePostRepo(["a"]); // "a" is used as a poster/gallery item
    const service = new MediaService(mediaRepo, postRepo);

    const result = await service.bulkDeleteMedia(["a", "b"]);

    expect(postRepo.findUsedMediaIds).toHaveBeenCalledTimes(1);
    expect(postRepo.findUsedMediaIds).toHaveBeenCalledWith(["a", "b"]);
    expect(result.blocked).toEqual([{ id: "a", reason: "MEDIA_IN_USE" }]);
    expect(result.deleted).toEqual(["b"]);
    expect(mediaRepo.deleteMany).toHaveBeenCalledWith(["b"]);
  });

  it("never force-deletes: if every id is in use, nothing is deleted and deleteMany is never called", async () => {
    const items = [media("a"), media("b")];
    const mediaRepo = makeMediaRepo(items);
    const postRepo = makePostRepo(["a", "b"]);
    const service = new MediaService(mediaRepo, postRepo);

    const result = await service.bulkDeleteMedia(["a", "b"]);

    expect(result.deleted).toEqual([]);
    expect(result.blocked.sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: "a", reason: "MEDIA_IN_USE" },
      { id: "b", reason: "MEDIA_IN_USE" },
    ]);
    expect(mediaRepo.deleteMany).not.toHaveBeenCalled();
    expect(storageService.deleteImages).not.toHaveBeenCalled();
  });

  it("de-duplicates repeated ids before checking or deleting", async () => {
    const items = [media("a")];
    const mediaRepo = makeMediaRepo(items);
    const postRepo = makePostRepo([]);
    const service = new MediaService(mediaRepo, postRepo);

    const result = await service.bulkDeleteMedia(["a", "a", "a"]);

    expect(postRepo.findUsedMediaIds).toHaveBeenCalledWith(["a"]);
    expect(mediaRepo.deleteMany).toHaveBeenCalledWith(["a"]);
    expect(result.deleted).toEqual(["a"]);
  });
});

// CP-50 point 4: binary-content hash dedup, hard block. uploadMedia hashes the raw file bytes
// before any resizing and checks the repo for an existing match before ever calling
// storageService.uploadImage — these tests prove both the block itself and that the (much more
// expensive) resize/upload work is skipped for a rejected duplicate.
describe("MediaService.uploadMedia — duplicate detection", () => {
  beforeEach(() => {
    vi.mocked(storageService.uploadImage).mockClear();
  });

  const makeFile = (content: string, name = "photo.png") => new File([content], name, { type: "image/png" });

  it("uploads normally and stores a real sha256 hash when no existing row matches", async () => {
    const mediaRepo = makeMediaRepo([]);
    const service = new MediaService(mediaRepo, makePostRepo());

    const result = await service.uploadMedia(makeFile("unique-bytes-1"), "user-1");

    expect(mediaRepo.findByContentHash).toHaveBeenCalledTimes(1);
    expect(storageService.uploadImage).toHaveBeenCalledTimes(1);
    expect(mediaRepo.save).toHaveBeenCalledTimes(1);
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("hard-blocks a duplicate (409 DUPLICATE_MEDIA) before touching storage, naming the existing match", async () => {
    const existing = media("existing-id");
    const mediaRepo = makeMediaRepo([]);
    mediaRepo.findByContentHash = vi.fn().mockResolvedValue(existing);
    const service = new MediaService(mediaRepo, makePostRepo());

    const error: unknown = await service.uploadMedia(makeFile("same-bytes"), "user-1").catch((e) => e);

    expect(error).toMatchObject({ statusCode: 409, errorCode: "DUPLICATE_MEDIA" });
    expect((error as { serialize: () => { details: unknown } }).serialize().details).toEqual([
      { field: "existingMediaId", message: "existing-id" },
      { field: "existingMediaName", message: "existing-id" },
    ]);
    expect(storageService.uploadImage).not.toHaveBeenCalled();
    expect(mediaRepo.save).not.toHaveBeenCalled();
  });

  it("two files with identical bytes but different names hash to the same value", async () => {
    const mediaRepo = makeMediaRepo([]);
    const service = new MediaService(mediaRepo, makePostRepo());

    await service.uploadMedia(makeFile("identical-content", "a.png"), "user-1");
    await service.uploadMedia(makeFile("identical-content", "a-totally-different-name.png"), "user-1");

    const calls = (mediaRepo.findByContentHash as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toBe(calls[1][0]);
  });

  it("different file content hashes to a different value", async () => {
    const mediaRepo = makeMediaRepo([]);
    const service = new MediaService(mediaRepo, makePostRepo());

    await service.uploadMedia(makeFile("content-a"), "user-1");
    await service.uploadMedia(makeFile("content-b"), "user-1");

    const calls = (mediaRepo.findByContentHash as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).not.toBe(calls[1][0]);
  });
});

describe("MediaService.uploadAndSaveMedia: orphan cleanup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("removes the uploaded objects when saving the row fails, and rethrows the original error", async () => {
    const repo = makeMediaRepo();
    const failure = new Error("db down");
    (repo.save as ReturnType<typeof vi.fn>).mockRejectedValue(failure);
    const service = new MediaService(repo, makePostRepo());

    await expect(service.uploadAndSaveMedia(Buffer.from("x"), "image/png", "user-1")).rejects.toBe(failure);

    expect(storageService.deleteImage).toHaveBeenCalledWith(
      "http://example.com/original.jpg",
      "http://example.com/thumb.jpg"
    );
  });

  it("turns a unique-index violation on content_hash into DUPLICATE_MEDIA naming the winner", async () => {
    const winner = media("winner");
    const repo = makeMediaRepo();
    (repo.save as ReturnType<typeof vi.fn>).mockRejectedValue(
      Object.assign(new Error("duplicate key"), {
        cause: { code: "23505", constraint_name: "media_content_hash_idx" },
      })
    );
    (repo.findByContentHash as ReturnType<typeof vi.fn>).mockResolvedValue(winner);
    const service = new MediaService(repo, makePostRepo());

    await expect(service.uploadAndSaveMedia(Buffer.from("x"), "image/png", "user-1")).rejects.toMatchObject({
      statusCode: 409,
      errorCode: "DUPLICATE_MEDIA",
    });
    expect(storageService.deleteImage).toHaveBeenCalled();
  });

  it("does not touch the bucket cleanup when the row is saved", async () => {
    const service = new MediaService(makeMediaRepo(), makePostRepo());

    await service.uploadAndSaveMedia(Buffer.from("x"), "image/png", "user-1");

    expect(storageService.deleteImage).not.toHaveBeenCalled();
  });
});
