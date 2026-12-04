import crypto from "crypto";
import http from "node:http";
import sharp from "sharp";
import { test, expect, APIRequestContext, APIResponse } from "@playwright/test";
import { adminContext, anonContext, clientIpFor } from "./helpers/auth";
import { expectSuccess, expectError } from "./helpers/client";
import { createMedia } from "./helpers/fixtures";
import { tinyJpeg } from "./helpers/images";

const PREVIEW_MAX = Number(process.env.NEXT_PUBLIC_MEDIA_PREVIEW_MAX_PX) || 1200;
const THUMB_MAX = Number(process.env.NEXT_PUBLIC_MEDIA_THUMBNAIL_MAX_PX) || 500;

const jpeg = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: crypto.randomInt(256), g: crypto.randomInt(256), b: crypto.randomInt(256) } } })
    .jpeg()
    .toBuffer();
const sha256 = (data: Buffer): string => crypto.createHash("sha256").update(data).digest("hex");

interface Parts {
  preview?: Buffer;
  thumbnail?: Buffer;
  contentHash?: string;
  fileName?: string;
}

interface MediaRow {
  id: string;
  originalUrl: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  orientation: string;
}

const file = (name: string, buffer: Buffer) => ({ name, mimeType: "image/jpeg", buffer });

// What the admin page sends: a portrait preview, its thumbnail, the hash of the original photo.
async function goodParts(): Promise<Required<Parts>> {
  return {
    preview: await jpeg(60, 80),
    thumbnail: await jpeg(30, 40),
    contentHash: sha256(crypto.randomBytes(32)),
    fileName: "photo.png",
  };
}

function send(context: APIRequestContext, parts: Parts): Promise<APIResponse> {
  const multipart: Record<string, string | ReturnType<typeof file>> = {};
  if (parts.preview) multipart.preview = file("preview.jpg", parts.preview);
  if (parts.thumbnail) multipart.thumbnail = file("thumb.jpg", parts.thumbnail);
  if (parts.contentHash !== undefined) multipart.contentHash = parts.contentHash;
  if (parts.fileName !== undefined) multipart.fileName = parts.fileName;
  return context.post("/api/v2/media", { multipart });
}

test.describe("media v2 (prepared in the browser)", () => {
  let admin: APIRequestContext;
  // Separate addresses, so the refusals do not eat into the upload limit of the others.
  let refused: APIRequestContext;
  let anon: APIRequestContext;

  test.beforeAll(async () => {
    admin = await adminContext("media-v2");
    refused = await adminContext("media-v2-refused");
    anon = await anonContext("media-v2");
  });

  test.afterAll(async () => {
    await admin.dispose();
    await refused.dispose();
    await anon.dispose();
  });

  const remove = async (id: string): Promise<void> => {
    await expectSuccess(await admin.delete(`/api/v1/media/${id}`));
  };
  // Counting all media would race with the other spec files. A refused or abandoned request that had still
  // stored a row would hold this hash, and the same photo would now answer DUPLICATE_MEDIA.
  const expectNothingStored = async (parts: Required<Parts>): Promise<void> => {
    await remove((await expectSuccess<MediaRow>(await send(admin, parts))).data.id);
  };

  test("stores both copies byte for byte, with the size of the preview", async () => {
    const parts = await goodParts();
    const { data } = await expectSuccess<MediaRow>(await send(admin, parts));
    expect([data.width, data.height, data.orientation]).toEqual([60, 80, "Portrait"]);

    expect(Buffer.compare(await (await anon.get(data.originalUrl)).body(), parts.preview)).toBe(0);
    expect(Buffer.compare(await (await anon.get(data.thumbnailUrl)).body(), parts.thumbnail)).toBe(0);
    await remove(data.id);
    expect((await anon.get(data.originalUrl)).status()).toBe(404);
  });

  test("the same original photo is a duplicate, also when it was first uploaded through v1", async () => {
    const original = await tinyJpeg();
    const first = await createMedia(admin, original, { filename: "v1.jpg", mimeType: "image/jpeg" });

    const body = await expectError(await send(admin, { ...(await goodParts()), contentHash: sha256(original) }), 409, "DUPLICATE_MEDIA");
    expect(body.error.details).toContainEqual({ field: "existingMediaId", message: first.id });
    await first.cleanup();
  });

  test("two simultaneous uploads of one photo: one wins, one is DUPLICATE_MEDIA", async () => {
    const parts = await goodParts();
    const responses = await Promise.all([send(admin, parts), send(admin, parts)]);
    expect(responses.map((response) => response.status()).sort()).toEqual([200, 409]);
    const winner = responses.find((response) => response.status() === 200)!;
    await remove((await expectSuccess<MediaRow>(winner)).data.id);
  });

  test("every bad input is refused with its code and stores nothing", async () => {
    const good = await goodParts();
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).png().toBuffer();
    const cases: Array<[Parts, number, string]> = [
      [{ ...good, preview: png }, 400, "UNSUPPORTED_IMAGE_FORMAT"],
      [{ ...good, preview: Buffer.from("plain text") }, 400, "IMAGE_UNREADABLE"],
      [{ ...good, thumbnail: good.thumbnail.subarray(0, -20) }, 400, "IMAGE_UNREADABLE"],
      [{ ...good, preview: await jpeg(PREVIEW_MAX + 1, 100) }, 400, "IMAGE_TOO_MANY_PIXELS"],
      [{ preview: await jpeg(800, 800), thumbnail: await jpeg(THUMB_MAX + 1, THUMB_MAX + 1), contentHash: good.contentHash, fileName: "a.jpg" }, 400, "IMAGE_TOO_MANY_PIXELS"],
      [{ ...good, thumbnail: await jpeg(40, 30) }, 400, "IMAGE_PROCESSING_FAILED"],
      [{ ...good, preview: Buffer.alloc(3 * 1024 * 1024 + 1, 1) }, 409, "FILE_TOO_LARGE"],
      [{ ...good, preview: Buffer.alloc(6 * 1024 * 1024, 1) }, 409, "FILE_TOO_LARGE"],
      [{ ...good, thumbnail: undefined }, 400, "VALIDATION_ERROR"],
      [{ ...good, contentHash: "abc" }, 400, "VALIDATION_ERROR"],
      [{ ...good, fileName: undefined }, 400, "VALIDATION_ERROR"],
    ];
    for (const [parts, status, code] of cases) {
      await expectError(await send(refused, parts), status, code);
    }
    await expectError(await refused.post("/api/v2/media", { data: {} }), 400, "VALIDATION_ERROR");
    await expectNothingStored(good);
  });

  test("needs an admin", async () => {
    await expectError(await send(anon, await goodParts()), 401);
  });

  test("a client that disconnects mid-upload leaves no row behind", async () => {
    const parts = await goodParts();
    const boundary = `----abort${crypto.randomUUID()}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="contentHash"\r\n\r\n${parts.contentHash}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="preview"; filename="preview.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      await jpeg(600, 800),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const cookie = (await admin.storageState()).cookies.map((item) => `${item.name}=${item.value}`).join("; ");
    const base = new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001");

    await new Promise<void>((resolve) => {
      const request = http.request({
        hostname: base.hostname,
        port: base.port,
        path: "/api/v2/media",
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "content-length": String(body.length),
          cookie,
          "x-forwarded-for": clientIpFor("media-v2-abort"),
        },
      });
      request.on("error", () => resolve());
      request.write(body.subarray(0, Math.floor(body.length / 2)));
      setTimeout(() => {
        request.destroy();
        resolve();
      }, 300);
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await expectNothingStored(parts);
  });
});
