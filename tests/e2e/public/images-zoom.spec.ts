import { test, expect, APIRequestContext, Browser, Page } from "@playwright/test";
import sharp from "sharp";
import { adminContext } from "../../api/helpers/auth";
import { createCategory, createCollection, createColor, createMedia } from "../../api/helpers/fixtures";

const FILE_KEY = "e2e-images-zoom";
const TITLE = "E2E Zoom Post";
const BASE = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001";

// A different colour per call, so the duplicate check does not refuse the next upload.
const picture = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: Math.floor(Math.random() * 256), g: Math.floor(Math.random() * 256), b: Math.floor(Math.random() * 256) } } })
    .png()
    .toBuffer();

const sharpLayer = (page: Page) => page.getByRole("link").filter({ has: page.getByAltText(TITLE) }).locator("img[srcset]");
const viewerImage = (page: Page) => page.locator("img[alt^='Gallery image']");
const scaleOf = (page: Page): Promise<number> =>
  viewerImage(page).evaluate((node) => Number(/scale\(([\d.]+)\)/.exec((node as HTMLImageElement).style.transform)?.[1]));
const loadedFile = (page: Page): Promise<string> => sharpLayer(page).evaluate((node) => (node as HTMLImageElement).currentSrc.split("/").pop() ?? "");

async function openPage(browser: Browser, width: number, density: number, hasTouch = false): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width, height: 844 }, deviceScaleFactor: density, hasTouch });
  return context.newPage();
}

test.describe("sharp pictures on the home cards and zoom in the fullscreen viewer", () => {
  let admin: APIRequestContext;
  let collection: Awaited<ReturnType<typeof createCollection>>;
  let color: Awaited<ReturnType<typeof createColor>>;
  let category: Awaited<ReturnType<typeof createCategory>>;
  let mediaItems: Awaited<ReturnType<typeof createMedia>>[];
  let post: { id: string; slug: string };

  test.beforeAll(async () => {
    admin = await adminContext(FILE_KEY);
    collection = await createCollection(admin, { title: { ru: "E2E Zoom Collection", en: "E2E Zoom Collection" } });
    color = await createColor(admin);
    category = await createCategory(admin, { collectionId: collection.id, colorId: color.id });
    mediaItems = [];
    for (let i = 1; i <= 3; i++) {
      mediaItems.push(await createMedia(admin, await picture(675, 900), { filename: `e2e-zoom-${i}.png` }));
    }
    const response = await admin.post("/api/v1/posts", {
      data: {
        status: "Published",
        title: { ru: TITLE, en: TITLE },
        collectionId: collection.id,
        categoryId: category.id,
        posterId: mediaItems[0].id,
        media: mediaItems.map((item, index) => ({ order: index + 1, mediaId: item.id })),
      },
    });
    expect(response.ok()).toBe(true);
    post = (await response.json()).data;
  });

  test.afterAll(async () => {
    await admin.delete(`/api/v1/posts/${post.id}`);
    await category.cleanup();
    for (const item of mediaItems) await item.cleanup();
    await collection.cleanup();
    await color.cleanup();
  });

  test("a dense phone screen gets the large copy over the thumbnail", async ({ browser }) => {
    const page = await openPage(browser, 390, 3);
    await page.goto("/ru");
    await expect(sharpLayer(page)).toHaveCSS("opacity", "1");
    expect(await loadedFile(page)).toBe("preview.jpg");
    await page.context().close();
  });

  test("an ordinary screen with small cards stays on the thumbnail", async ({ browser }) => {
    // The narrowest phone layout at 1x: the card (272px) is smaller than the thumbnail of any configured size.
    const page = await openPage(browser, 320, 1);
    await page.goto("/ru");
    await expect(sharpLayer(page)).toHaveCSS("opacity", "1");
    expect(await loadedFile(page)).toBe("thumb.jpg");
    await page.context().close();
  });

  test("when the large copy does not arrive, the thumbnail stays", async ({ browser }) => {
    const page = await openPage(browser, 390, 3);
    await page.route("**/preview.jpg", (route) => route.abort());
    await page.goto("/ru");
    await expect(page.getByAltText(TITLE)).toBeVisible();
    await expect.poll(() => page.getByAltText(TITLE).evaluate((node) => (node as HTMLImageElement).currentSrc.endsWith("thumb.jpg"))).toBe(true);
    await expect(sharpLayer(page)).toHaveCSS("opacity", "0");
    await page.context().close();
  });

  test("when neither file arrives, the card shows the placeholder", async ({ browser }) => {
    const page = await openPage(browser, 390, 3);
    await page.route(/\/(thumb|preview)\.jpg$/, (route) => route.abort());
    await page.goto("/ru");
    await expect(page.getByAltText(TITLE)).toHaveAttribute("src", /^data:image\/svg/);
    await expect(sharpLayer(page)).toHaveCSS("opacity", "0");
    await page.context().close();
  });

  test("mouse: wheel zooms, drag pans without changing the picture, double click rests", async ({ browser }) => {
    const page = await openPage(browser, 1280, 1);
    await page.goto(`/ru/posts/${post.slug}`);
    await page.locator("div.break-inside-avoid").first().click();
    await expect(page.getByText("1 / 3")).toBeVisible();
    await expect(viewerImage(page)).toBeVisible();
    const box = (await viewerImage(page).boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, -600);
    await expect.poll(() => scaleOf(page)).toBeGreaterThan(2);

    await page.mouse.down();
    await page.mouse.move(center.x - 300, center.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText("1 / 3")).toBeVisible();

    await page.mouse.dblclick(center.x, center.y);
    await expect.poll(() => scaleOf(page)).toBe(1);

    await page.mouse.dblclick(center.x, center.y);
    await expect.poll(() => scaleOf(page)).toBe(2.5);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("2 / 3")).toBeVisible();
    await expect.poll(() => scaleOf(page)).toBe(1);

    // A click outside the picture still closes the viewer.
    await page.mouse.click(40, 400);
    await expect(page.getByText("2 / 3")).not.toBeVisible();
    await page.context().close();
  });

  test("fingers: pinch zooms, one finger then pans, double tap rests, swipe turns the picture", async ({ browser }) => {
    const page = await openPage(browser, 390, 3, true);
    await page.goto(`/ru/posts/${post.slug}`);
    await page.locator("div.break-inside-avoid").first().tap();
    await expect(page.getByText("1 / 3")).toBeVisible();
    await expect(viewerImage(page)).toBeVisible();
    await page.waitForTimeout(400);
    const box = (await viewerImage(page).boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const session = await page.context().newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd", xs: number[]): Promise<void> => {
      await session.send("Input.dispatchTouchEvent", { type, touchPoints: xs.map((x, id) => ({ x, y: center.y, id })) });
    };
    const drag = async (from: number[], to: number[]): Promise<void> => {
      await touch("touchStart", from);
      for (let step = 1; step <= 6; step++) await touch("touchMove", from.map((x, i) => x + ((to[i] - x) * step) / 6));
      await touch("touchEnd", []);
    };

    await drag([center.x - 30, center.x + 30], [center.x - 90, center.x + 90]);
    await expect.poll(() => scaleOf(page)).toBeCloseTo(3, 1);
    await expect(page.getByText("1 / 3")).toBeVisible();

    await drag([center.x + 100], [center.x - 100]);
    await expect(page.getByText("1 / 3")).toBeVisible();

    await page.touchscreen.tap(center.x, center.y);
    await page.touchscreen.tap(center.x, center.y);
    await expect.poll(() => scaleOf(page)).toBe(1);

    await drag([center.x + 100], [center.x - 100]);
    await expect(page.getByText("2 / 3")).toBeVisible();
    await page.context().close();
  });
});
