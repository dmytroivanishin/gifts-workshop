import { describe, it, expect, vi, afterEach } from "vitest";
import sharp from "sharp";
import { StorageService } from "@/modules/storage/StorageService";
import { LocalFolderStorage } from "@/modules/storage/localFolderStorage";

// The write time limit must be switched off when the upload ends. While it was left running, Node kept
// the signal, and with it the request and a copy of the uploaded file, until the process restarted.
describe("StorageService.uploadImage: the write time limit", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const photo = (): Promise<Buffer> =>
    sharp({ create: { width: 40, height: 30, channels: 3, background: "#336699" } }).jpeg().toBuffer();

  it.each([
    ["both writes succeed", false],
    ["the second write fails", true],
  ])("is cleared and detached from the request when %s", async (_name, failSecond) => {
    const input = await photo();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writeSignals: AbortSignal[] = [];
    const timersDuringWrite: number[] = [];
    vi.spyOn(LocalFolderStorage.prototype, "ensureReady").mockResolvedValue(undefined);
    vi.spyOn(LocalFolderStorage.prototype, "remove").mockResolvedValue({ removed: [], failed: [] });
    vi.spyOn(LocalFolderStorage.prototype, "put").mockImplementation(async (_key, _data, options) => {
      writeSignals.push(options!.signal!);
      timersDuringWrite.push(vi.getTimerCount());
      if (failSecond && writeSignals.length === 2) throw new Error("disk");
    });
    const request = new AbortController();

    const upload = new StorageService().uploadImage(input, request.signal);
    if (failSecond) await expect(upload).rejects.toThrow("disk");
    else await upload;

    expect(timersDuringWrite).toEqual([1, 1]);
    expect(vi.getTimerCount()).toBe(0);
    request.abort();
    expect(writeSignals.map((signal) => signal.aborted)).toEqual([false, false]);
  });
});
