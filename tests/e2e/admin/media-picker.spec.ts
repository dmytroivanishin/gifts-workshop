import { test, expect, APIRequestContext, Page } from "@playwright/test";
import { adminContext } from "../../api/helpers/auth";
import { createMedia, createPost } from "../../api/helpers/fixtures";
import { loginAsAdmin } from "../helpers/auth";

const FILE_KEY = "e2e-media-picker";

test.describe("admin post editor: what the media picker offers", () => {
  let admin: APIRequestContext;
  let free: Awaited<ReturnType<typeof createMedia>>;
  let ownCover: Awaited<ReturnType<typeof createMedia>>;
  let ownSecond: Awaited<ReturnType<typeof createMedia>>;
  let elsewhere: Awaited<ReturnType<typeof createMedia>>;
  let post: Awaited<ReturnType<typeof createPost>>;
  let otherPost: Awaited<ReturnType<typeof createPost>>;

  test.beforeAll(async () => {
    admin = await adminContext(FILE_KEY);
    free = await createMedia(admin);
    ownCover = await createMedia(admin);
    ownSecond = await createMedia(admin);
    elsewhere = await createMedia(admin);
    otherPost = await createPost(admin, { status: "Draft", posterId: elsewhere.id });
    post = await createPost(admin, { status: "Draft", title: { ru: "E2E Picker Post" } });
    const res = await admin.put(`/api/v1/posts/${post.id}`, {
      data: {
        status: "Draft",
        title: { ru: "E2E Picker Post" },
        posterId: ownCover.id,
        media: [
          { mediaId: ownCover.id, order: 1 },
          { mediaId: ownSecond.id, order: 2 },
        ],
      },
    });
    expect(res.ok()).toBe(true);
  });

  test.afterAll(async () => {
    for (const item of [post, otherPost, free, ownCover, ownSecond, elsewhere]) await item.cleanup();
    await admin.dispose();
  });

  const option = (page: Page, id: string) => page.getByTestId(`media-option-${id}`);
  const tile = (page: Page, id: string) => page.getByTestId(`media-tile-${id}`);
  const openPicker = (page: Page) => page.getByText("add_media").click();
  const confirm = (page: Page) => page.getByText("confirm_selection").click();
  const TICKED = /border-primary/;
  const optionIds = (page: Page) =>
    page
      .locator("[data-test-id^='media-option-']")
      .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-test-id")?.replace("media-option-", "")));

  test("offers free and own media, hides media held elsewhere, and unticking the cover moves it", async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(`/admin/posts/${post.id}`);
    await expect(tile(page, ownCover.id)).toBeVisible();

    await openPicker(page);
    await expect(option(page, free.id)).toBeVisible();
    await expect(option(page, ownCover.id)).toHaveClass(TICKED);
    await expect(option(page, ownSecond.id)).toHaveClass(TICKED);
    await expect(option(page, elsewhere.id)).toHaveCount(0);
    // The post's own media lead the list, in gallery order, even though newer free media exist.
    expect((await optionIds(page)).slice(0, 2)).toEqual([ownCover.id, ownSecond.id]);

    // Unticking does not make the card vanish, so it can be ticked back at once.
    await option(page, ownCover.id).click();
    await expect(option(page, ownCover.id)).not.toHaveClass(TICKED);
    expect((await optionIds(page)).slice(0, 2)).toEqual([ownCover.id, ownSecond.id]);
    await confirm(page);
    await expect(tile(page, ownCover.id)).toHaveCount(0);
    await expect(tile(page, ownSecond.id)).toHaveClass(TICKED);

    // Not saved yet: the post still holds it on the server, and the picker still offers it.
    await openPicker(page);
    await expect(option(page, ownCover.id)).toBeVisible();
    await expect(option(page, ownCover.id)).not.toHaveClass(TICKED);
    // Removed but not saved: still in the top group, after what is in the gallery now.
    expect((await optionIds(page)).slice(0, 2)).toEqual([ownSecond.id, ownCover.id]);
    await confirm(page);

    await page.locator("button:has(svg.lucide-save)").click();
    await page.waitForURL(/\/admin\/posts$/);

    const saved = (await (await admin.get(`/api/v1/posts/${post.id}`)).json()).data;
    expect(saved.posterId).toBe(ownSecond.id);
    expect(saved.media.map((item: { mediaId: string }) => item.mediaId)).toEqual([ownSecond.id]);

    // Saved and now held by nobody, so it is offered as free.
    await page.goto(`/admin/posts/${post.id}`);
    await openPicker(page);
    await expect(option(page, ownCover.id)).toBeVisible();
  });

  test("a pasted media held by another post is shown ticked and is not lost on confirm", async ({ page }) => {
    await loginAsAdmin(page);
    await page.evaluate((id) => {
      window.localStorage.setItem("admin_media_clipboard", JSON.stringify({ ids: [id], copiedAt: Date.now() }));
    }, elsewhere.id);
    await page.goto(`/admin/posts/${post.id}`);

    await page.getByTestId("paste-media-button").click();
    await expect(tile(page, elsewhere.id)).toBeVisible();

    await openPicker(page);
    await expect(option(page, elsewhere.id)).toHaveClass(TICKED);
    await confirm(page);
    await expect(tile(page, elsewhere.id)).toBeVisible();
  });

  test("unticking every media removes the cover too, and the media becomes free after saving", async ({ page }) => {
    const only = await createMedia(admin);
    const draft = await createPost(admin, { status: "Draft", title: { ru: "E2E Picker Empty" }, posterId: only.id });
    try {
      const attached = await admin.put(`/api/v1/posts/${draft.id}`, {
        data: { status: "Draft", title: { ru: "E2E Picker Empty" }, posterId: only.id, media: [{ mediaId: only.id, order: 1 }] },
      });
      expect(attached.ok()).toBe(true);

      await loginAsAdmin(page);
      await page.goto(`/admin/posts/${draft.id}`);
      await expect(tile(page, only.id)).toHaveClass(TICKED);
      await openPicker(page);
      await option(page, only.id).click();
      await confirm(page);
      await expect(tile(page, only.id)).toHaveCount(0);
      await page.locator("button:has(svg.lucide-save)").click();
      await page.waitForURL(/\/admin\/posts$/);

      const saved = (await (await admin.get(`/api/v1/posts/${draft.id}`)).json()).data;
      expect(saved.posterId).toBeNull();
      expect(saved.media).toEqual([]);
      // Held by nobody now: the library lets it be deleted.
      expect((await admin.delete(`/api/v1/media/${only.id}`)).status()).toBe(200);
    } finally {
      await draft.cleanup();
      await only.cleanup();
    }
  });
});
