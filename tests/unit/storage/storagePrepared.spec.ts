import { describe, it, expect, vi, afterEach } from "vitest";
import sharp from "sharp";
import { StorageService } from "@/modules/storage/StorageService";
import { LocalFolderStorage } from "@/modules/storage/localFolderStorage";

const jpeg = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: "#336699" } }).jpeg().toBuffer();

describe("StorageService: copies already resized in the browser", () => {
  afterEach(() => vi.restoreAllMocks());
  const service = new StorageService();
  const check = (buffer: Buffer) => service.inspectPrepared(buffer, 100, "preview");

  it("reads the size of a good JPG", async () => {
    await expect(check(await jpeg(100, 60))).resolves.toEqual({ width: 100, height: 60 });
  });

  it.each([
    ["a PNG", () => sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).png().toBuffer(), "UNSUPPORTED_IMAGE_FORMAT"],
    ["not an image", async () => Buffer.from("plain text"), "IMAGE_UNREADABLE"],
    ["a file cut short", async () => (await jpeg(100, 60)).subarray(0, -20), "IMAGE_UNREADABLE"],
    ["a side over the limit", () => jpeg(101, 60), "IMAGE_TOO_MANY_PIXELS"],
    ["a picture still lying on its side", async () => sharp(await jpeg(60, 40)).withMetadata({ orientation: 6 }).toBuffer(), "IMAGE_PROCESSING_FAILED"],
  ])("refuses %s with a code and the reason", async (_name, make, code) => {
    const error = await check(await make()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ errorCode: code, statusCode: 400 });
    expect((error as { serialize: () => { details: unknown[] } }).serialize().details).toEqual([
      { field: "preview", message: expect.any(String) },
    ]);
  });

  it("stores the bytes exactly as sent", async () => {
    const written: Buffer[] = [];
    vi.spyOn(LocalFolderStorage.prototype, "ensureReady").mockResolvedValue(undefined);
    vi.spyOn(LocalFolderStorage.prototype, "put").mockImplementation(async (_key, data) => {
      written.push(data);
    });
    const preview = await jpeg(60, 80);
    const thumbnail = await jpeg(30, 40);

    const result = await service.storePrepared(preview, thumbnail, { width: 60, height: 80 });

    expect(written).toEqual([preview, thumbnail]);
    expect(result).toMatchObject({ width: 60, height: 80, orientation: "Portrait" });
    expect(result.originalUrl).toMatch(/\/preview\.jpg$/);
    expect(result.thumbnailUrl).toMatch(/\/thumb\.jpg$/);
  });

  it("removes the first file when the second cannot be written", async () => {
    const keys: string[] = [];
    vi.spyOn(LocalFolderStorage.prototype, "ensureReady").mockResolvedValue(undefined);
    const remove = vi.spyOn(LocalFolderStorage.prototype, "remove").mockResolvedValue({ removed: [], failed: [] });
    vi.spyOn(LocalFolderStorage.prototype, "put").mockImplementation(async (key) => {
      keys.push(key);
      if (keys.length === 2) throw new Error("disk full");
    });

    await expect(service.storePrepared(await jpeg(10, 10), await jpeg(5, 5), { width: 10, height: 10 })).rejects.toThrow("disk full");
    expect(remove).toHaveBeenCalledWith([keys[0]]);
  });
});
