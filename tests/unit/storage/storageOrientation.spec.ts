import { describe, it, expect, vi, afterEach } from "vitest";
import sharp from "sharp";
import { StorageService } from "@/modules/storage/StorageService";
import { LocalFolderStorage } from "@/modules/storage/localFolderStorage";

// A phone often stores a vertical photo lying on its side and adds an EXIF note saying how to turn it.
// The note is dropped when we re-encode, so the turn has to be applied to the pixels first.
describe("StorageService.uploadImage: the camera's orientation note", () => {
  afterEach(() => vi.restoreAllMocks());

  // Stored 800x600, left half red, right half blue, with the note "turn 90 degrees clockwise" (6):
  // a viewer shows it 600x800 with red on top.
  async function phonePhoto(): Promise<Buffer> {
    const blue = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#0000ff" } }).png().toBuffer();
    return sharp({ create: { width: 800, height: 600, channels: 3, background: "#ff0000" } })
      .composite([{ input: blue, left: 400, top: 0 }])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
  }

  it("stores both files already turned, without the note", async () => {
    const stored: Buffer[] = [];
    vi.spyOn(LocalFolderStorage.prototype, "ensureReady").mockResolvedValue(undefined);
    vi.spyOn(LocalFolderStorage.prototype, "put").mockImplementation(async (_key, data) => {
      stored.push(data);
    });

    const result = await new StorageService().uploadImage(await phonePhoto());

    expect([result.width, result.height, result.orientation]).toEqual([600, 800, "Portrait"]);
    expect(stored).toHaveLength(2);
    for (const file of stored) {
      const metadata = await sharp(file).metadata();
      expect(metadata.height).toBeGreaterThan(metadata.width!);
      expect(metadata.orientation).toBeUndefined();
      const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
      const pixel = (y: number): number[] => {
        const at = (y * info.width + Math.floor(info.width / 2)) * info.channels;
        return [data[at], data[at + 2]];
      };
      const [topRed, topBlue] = pixel(Math.floor(info.height * 0.1));
      const [bottomRed, bottomBlue] = pixel(Math.floor(info.height * 0.9));
      expect(topRed).toBeGreaterThan(topBlue);
      expect(bottomBlue).toBeGreaterThan(bottomRed);
    }
  });
});
