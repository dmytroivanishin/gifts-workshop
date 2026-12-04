import crypto from "crypto";
import { test, expect, request, APIRequestContext, Page } from "@playwright/test";
import { adminContext } from "../../api/helpers/auth";
import { createComment, createPost } from "../../api/helpers/fixtures";
import { loginAsAdmin } from "../helpers/auth";

// Both lists load in portions (10 posts, 15 comments): one row more than that must arrive on scroll.
test.use({ viewport: { width: 390, height: 844 } });

const FILE_KEY = "e2e-list-scroll";

async function scrollUntilVisible(page: Page, texts: string[]): Promise<void> {
  await expect(async () => {
    await page.mouse.wheel(0, 6000);
    for (const text of texts) {
      await expect(page.getByText(text, { exact: true }).filter({ visible: true })).toBeVisible({ timeout: 200 });
    }
  }).toPass({ timeout: 10_000 });
}

test.describe("admin lists load the next portion on scroll", () => {
  let admin: APIRequestContext;
  const cleanups: Array<() => Promise<void>> = [];

  test.beforeAll(async () => {
    admin = await adminContext(FILE_KEY);
  });

  test.afterAll(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await admin.dispose();
  });

  test("posts: the eleventh post appears", async ({ page }) => {
    const run = crypto.randomUUID().slice(0, 8);
    const titles = Array.from({ length: 11 }, (_, index) => `Scroll ${run} ${index}`);
    for (const title of titles) {
      const post = await createPost(admin, { title: { ru: title, en: title } });
      cleanups.push(post.cleanup);
    }

    await loginAsAdmin(page);
    await scrollUntilVisible(page, titles);
  });

  test("comments: the sixteenth comment appears", async ({ page, baseURL }) => {
    const run = crypto.randomUUID().slice(0, 8);
    const post = await createPost(admin, { status: "Published" });
    // Deleting the post removes its comments with it.
    cleanups.push(post.cleanup);
    const texts = Array.from({ length: 16 }, (_, index) => `Scroll ${run} ${index}`);
    for (const text of texts) {
      // A separate address for each, or the public comment limit (5 per 10 minutes) stops the setup.
      const visitor = await request.newContext({ baseURL, extraHTTPHeaders: { "x-forwarded-for": crypto.randomUUID().slice(0, 15) } });
      await createComment(visitor, post.id, { text });
      await visitor.dispose();
    }

    await loginAsAdmin(page);
    await page.goto("/admin/comments");
    await scrollUntilVisible(page, texts);
  });
});
