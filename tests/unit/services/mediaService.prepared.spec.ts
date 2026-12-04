import { createHash } from "crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";

// v2 upload: what is left behind, and what is logged, when something goes wrong at each step.
vi.mock("@/modules/storage/StorageService", () => ({
  storageService: {
    inspectPrepared: vi.fn(),
    storePrepared: vi.fn(),
    deleteImage: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@/modules/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { MediaService } from "@/services/mediaService";
import { storageService } from "@/modules/storage/StorageService";
import { logger } from "@/modules/logger";
import { ClientAbortedError } from "@/common/errors/clientAborted";
import { ImageError } from "@/common/errors/image";
import type { IMediaRepository, IPostRepository } from "@/interfaces/repositories";
import type { Media } from "@/types";

const stored = {
  originalUrl: "http://example.com/static/media/bucket/preview.jpg",
  thumbnailUrl: "http://example.com/static/media/bucket/thumb.jpg",
  displayName: "generatedname",
  width: 100,
  height: 80,
  orientation: "Landscape" as const,
};
const inspect = () => vi.mocked(storageService.inspectPrepared);
const store = () => vi.mocked(storageService.storePrepared);
const deleteImage = () => vi.mocked(storageService.deleteImage);

const makeRepo = () => {
  const repo = {
    findByContentHash: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockImplementation((media: Media) => Promise.resolve(media)),
    delete: vi.fn().mockResolvedValue(true),
  };
  return repo as typeof repo & IMediaRepository;
};
const hash = "a".repeat(64);
const upload = () => ({
  preview: new File(["preview"], "preview.jpg"),
  thumbnail: new File(["thumb"], "thumb.jpg"),
  contentHash: hash,
  fileName: "photo.png",
});
const run = (repo: IMediaRepository, signal?: AbortSignal): Promise<unknown> =>
  new MediaService(repo, {} as IPostRepository).uploadPreparedMedia(upload(), "user-1", signal).catch((error: unknown) => error);

const expectLogged = (level: "warn" | "error", fields: Record<string, unknown>): void => {
  expect(logger[level]).toHaveBeenCalledWith(expect.any(String), expect.objectContaining(fields));
};

describe("MediaService.uploadPreparedMedia", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inspect().mockImplementation(async (_buffer, _max, field) => (field === "preview" ? { width: 100, height: 80 } : { width: 50, height: 40 }));
    store().mockResolvedValue(stored);
  });

  it("saves one row with the hash of the original photo", async () => {
    const repo = makeRepo();
    await expect(run(repo)).resolves.toMatchObject({ contentHash: hash, userId: "user-1", width: 100, height: 80 });
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(deleteImage()).not.toHaveBeenCalled();
  });

  it("hashes the preview when the browser could not hash the original", async () => {
    const repo = makeRepo();
    await new MediaService(repo, {} as IPostRepository).uploadPreparedMedia({ ...upload(), contentHash: undefined }, "user-1");
    expect(repo.findByContentHash).toHaveBeenCalledWith(createHash("sha256").update("preview").digest("hex"));
  });

  it("answers DUPLICATE_MEDIA without writing anything", async () => {
    const repo = makeRepo();
    repo.findByContentHash.mockResolvedValue({ id: "m1", displayName: "old" });
    await expect(run(repo)).resolves.toMatchObject({ errorCode: "DUPLICATE_MEDIA" });
    expect(store()).not.toHaveBeenCalled();
    expectLogged("warn", { code: "UPLOAD_REJECTED", reason: "DUPLICATE_MEDIA", fileName: "photo.png" });
  });

  it("writes nothing for a refused picture and logs why", async () => {
    const repo = makeRepo();
    inspect().mockRejectedValue(new ImageError("IMAGE_UNREADABLE", "The image is incomplete."));
    await expect(run(repo)).resolves.toMatchObject({ errorCode: "IMAGE_UNREADABLE" });
    expect(store()).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
    expectLogged("warn", { code: "UPLOAD_REJECTED", reason: "IMAGE_UNREADABLE", detail: "The image is incomplete.", stage: "checking" });
  });

  it("refuses a thumbnail with other proportions", async () => {
    inspect().mockImplementation(async (_buffer, _max, field) => (field === "preview" ? { width: 100, height: 80 } : { width: 40, height: 50 }));
    await expect(run(makeRepo())).resolves.toMatchObject({ errorCode: "IMAGE_PROCESSING_FAILED" });
    expect(store()).not.toHaveBeenCalled();
  });

  it("logs a failed file write and saves no row", async () => {
    const repo = makeRepo();
    store().mockRejectedValue(new Error("ENOSPC"));
    await expect(run(repo)).resolves.toMatchObject({ message: "ENOSPC" });
    expect(repo.save).not.toHaveBeenCalled();
    expectLogged("error", { code: "UPLOAD_FAILED", stage: "writing-files", reason: "ENOSPC" });
  });

  it("removes both files when the row cannot be saved", async () => {
    const repo = makeRepo();
    repo.save.mockRejectedValue(new Error("db down"));
    await expect(run(repo)).resolves.toMatchObject({ message: "db down" });
    expect(deleteImage()).toHaveBeenCalledWith(stored.originalUrl, stored.thumbnailUrl);
    expectLogged("error", { code: "UPLOAD_FAILED", stage: "saving-row", reason: "db down" });
  });

  it("turns a lost race on the same photo into DUPLICATE_MEDIA", async () => {
    const repo = makeRepo();
    repo.findByContentHash.mockResolvedValueOnce(undefined).mockResolvedValue({ id: "m1", displayName: "winner" });
    repo.save.mockRejectedValue({ cause: { code: "23505", constraint_name: "media_content_hash_idx" } });
    await expect(run(repo)).resolves.toMatchObject({ errorCode: "DUPLICATE_MEDIA" });
    expect(deleteImage()).toHaveBeenCalledTimes(1);
  });

  it("stores nothing when the client left before processing", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await run(makeRepo(), controller.signal);
    expect(error).toBeInstanceOf(ClientAbortedError);
    expect(error).toMatchObject({ stage: "before-processing" });
    expect(store()).not.toHaveBeenCalled();
    expectLogged("warn", { code: "UPLOAD_ABORTED", stage: "before-processing" });
  });

  it("reports a client leaving during the write as an abort, not a failure", async () => {
    const controller = new AbortController();
    store().mockImplementation(async () => {
      controller.abort();
      throw new Error("write stopped");
    });
    await expect(run(makeRepo(), controller.signal)).resolves.toMatchObject({ stage: "storing" });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("removes the files when the client left after they were written", async () => {
    const repo = makeRepo();
    const controller = new AbortController();
    store().mockImplementation(async () => {
      controller.abort();
      return stored;
    });
    await expect(run(repo, controller.signal)).resolves.toMatchObject({ stage: "before-save" });
    expect(repo.save).not.toHaveBeenCalled();
    expect(deleteImage()).toHaveBeenCalledWith(stored.originalUrl, stored.thumbnailUrl);
  });

  it("removes the row and the files when the client left after the save", async () => {
    const repo = makeRepo();
    const controller = new AbortController();
    repo.save.mockImplementation(async (media: Media) => {
      controller.abort();
      return media;
    });
    await expect(run(repo, controller.signal)).resolves.toMatchObject({ stage: "after-save" });
    expect(repo.delete).toHaveBeenCalledTimes(1);
    expect(deleteImage()).toHaveBeenCalledTimes(1);
  });
});
