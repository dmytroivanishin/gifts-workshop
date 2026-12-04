import crypto from "crypto";
import sharp from "sharp";
import { test, expect, APIRequestContext, Page } from "@playwright/test";
import { loginAsAdmin } from "../helpers/auth";
import { adminContext } from "../../api/helpers/auth";

// The browser makes the preview and the thumbnail itself. These tests look at the files that reach the disk.
const PREVIEW_MAX = Number(process.env.NEXT_PUBLIC_MEDIA_PREVIEW_MAX_PX) || 1200;
const THUMB_MAX = Number(process.env.NEXT_PUBLIC_MEDIA_THUMBNAIL_MAX_PX) || 500;

interface Stored {
  id: string;
  originalUrl: string;
  thumbnailUrl: string;
  width: number;
  height: number;
}

const colour = (): { r: number; g: number; b: number } => ({ r: 255, g: crypto.randomInt(60), b: crypto.randomInt(60) });

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<Stored> {
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().includes("/api/v2/media") && res.request().method() === "POST"),
    page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer }),
  ]);
  expect(response.status()).toBe(200);
  return (await response.json()).data as Stored;
}

async function download(admin: APIRequestContext, url: string): Promise<{ data: Buffer; width: number; height: number; format?: string; pixel: (x: number, y: number) => number[] }> {
  const data = await (await admin.get(url)).body();
  const metadata = await sharp(data).metadata();
  const { data: raw, info } = await sharp(data).raw().toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number): number[] => {
    const at = (Math.floor(y * (info.height - 1)) * info.width + Math.floor(x * (info.width - 1))) * info.channels;
    return [raw[at], raw[at + 1], raw[at + 2]];
  };
  return { data, width: metadata.width!, height: metadata.height!, format: metadata.format, pixel };
}

test.describe("admin media: pictures prepared in the browser", () => {
  let admin: APIRequestContext;
  const created: string[] = [];

  test.beforeAll(async () => {
    admin = await adminContext("e2e-media-prepare");
  });

  test.afterAll(async () => {
    for (const id of created) await admin.delete(`/api/v1/media/${id}`);
    await admin.dispose();
  });

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto("/admin/media");
  });

  test("a phone JPG lying on its side is stored upright, resized, as two JPGs", async ({ page }) => {
    // Stored 2400x1800, left half red, right half blue, with the note "turn 90 degrees clockwise" (6).
    const blue = await sharp({ create: { width: 1200, height: 1800, channels: 3, background: "#0000ff" } }).png().toBuffer();
    const photo = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: colour() } })
      .composite([{ input: blue, left: 1200, top: 0 }])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();

    const media = await upload(page, "phone.jpg", "image/jpeg", photo);
    created.push(media.id);
    expect([media.width, media.height]).toEqual([(PREVIEW_MAX * 3) / 4, PREVIEW_MAX]);

    const preview = await download(admin, media.originalUrl);
    const thumbnail = await download(admin, media.thumbnailUrl);
    expect([preview.format, thumbnail.format]).toEqual(["jpeg", "jpeg"]);
    expect([thumbnail.width, thumbnail.height]).toEqual([(THUMB_MAX * 3) / 4, THUMB_MAX]);
    for (const image of [preview, thumbnail]) {
      expect(image.pixel(0.5, 0.1)[0]).toBeGreaterThan(200);
      expect(image.pixel(0.5, 0.9)[2]).toBeGreaterThan(200);
    }
  });

  test("the transparent part of a PNG becomes white, and a small picture is not enlarged", async ({ page }) => {
    const square = await sharp({ create: { width: 40, height: 60, channels: 4, background: { ...colour(), alpha: 1 } } }).png().toBuffer();
    const png = await sharp({ create: { width: 80, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: square, left: 0, top: 0 }])
      .png()
      .toBuffer();

    const media = await upload(page, "cut-out.png", "image/png", png);
    created.push(media.id);
    expect([media.width, media.height]).toEqual([80, 60]);
    const preview = await download(admin, media.originalUrl);
    for (const channel of preview.pixel(0.9, 0.5)) expect(channel).toBeGreaterThan(245);
  });

  test("a file that cannot be prepared is listed with its reason and nothing is sent", async ({ page }) => {
    let sent = 0;
    page.on("request", (request) => {
      if (request.url().includes("/api/v2/media")) sent++;
    });
    const broken = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200)]);
    const cut = (await sharp({ create: { width: 600, height: 400, channels: 3, background: colour() } }).jpeg().toBuffer()).subarray(0, 200);
    const disguised = await sharp({ create: { width: 10, height: 10, channels: 3, background: colour() } }).gif().toBuffer();

    await page.locator('input[type="file"]').setInputFiles([
      { name: "broken.png", mimeType: "image/png", buffer: broken },
      { name: "cut.jpg", mimeType: "image/jpeg", buffer: cut },
      { name: "disguised.jpg", mimeType: "image/jpeg", buffer: disguised },
      { name: "moving.gif", mimeType: "image/gif", buffer: disguised },
    ]);

    // The test database may or may not hold the texts: either the key or the Russian text is shown.
    const line = (name: string) => page.locator("li:not([data-sonner-toast])", { hasText: name });
    await expect(line("broken.png")).toContainText(/IMAGE_UNREADABLE|Не удалось прочитать/);
    await expect(line("cut.jpg")).toContainText(/IMAGE_UNREADABLE|Не удалось прочитать/);
    await expect(line("disguised.jpg")).toContainText(/UNSUPPORTED_IMAGE_FORMAT|Неподдерживаемый формат/);
    await expect(line("moving.gif")).toContainText(/UNSUPPORTED_IMAGE_FORMAT|Неподдерживаемый формат/);
    expect(sent).toBe(0);
  });
});
