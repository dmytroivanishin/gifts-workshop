import { test, expect, APIRequestContext } from "@playwright/test";
import { adminContext } from "../../api/helpers/auth";
import { createPost } from "../../api/helpers/fixtures";
import { loginAsAdmin } from "../helpers/auth";

const FILE_KEY = "e2e-post-create";
const EDITOR_URL = /\/admin\/posts\/([0-9a-f-]{36})/;

test.describe("admin posts list: creating a post", () => {
  let admin: APIRequestContext;
  let existing: Awaited<ReturnType<typeof createPost>>;
  let createdId: string | undefined;

  test.beforeAll(async () => {
    admin = await adminContext(FILE_KEY);
    existing = await createPost(admin, { status: "Draft", title: { ru: "E2E Create Existing" } });
  });

  test.afterAll(async () => {
    if (createdId) await admin.delete(`/api/v1/posts/${createdId}`);
    await existing.cleanup();
    await admin.dispose();
  });

  test("the editor opens at once and the new draft never flashes in the list; it is there on return", async ({ page }) => {
    // Every editor link the list ever shows while it is still the current page.
    await page.addInitScript(() => {
      const seen = new Set<string>();
      Object.assign(window, { seenOnList: seen });
      new MutationObserver(() => {
        if (location.pathname !== "/admin/posts") return;
        document.querySelectorAll('a[href^="/admin/posts/"]').forEach((link) => seen.add(link.getAttribute("href") ?? ""));
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    });
    // A slow route change is what made the draft visible in the list: widen that window.
    await page.route(/\/admin\/posts\/[0-9a-f-]{36}/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.continue();
    });

    await loginAsAdmin(page);
    await page.goto("/admin/posts");
    await expect(page.getByText("E2E Create Existing").first()).toBeVisible();

    await page.getByRole("button", { name: /add_post/ }).first().click();
    await page.waitForURL(EDITOR_URL);
    createdId = EDITOR_URL.exec(page.url())?.[1];
    await expect(page.getByLabel("title")).toHaveValue(/^Без названия #\d+$/);

    const seen = await page.evaluate(() => [...(window as unknown as { seenOnList: Set<string> }).seenOnList]);
    expect(seen).toContain(`/admin/posts/${existing.id}`);
    expect(seen).not.toContain(`/admin/posts/${createdId}`);

    await page.locator('a[href="/admin/posts"]').first().click();
    await page.waitForURL(/\/admin\/posts$/);
    await expect(page.locator(`a[href="/admin/posts/${createdId}"]`).first()).toBeAttached();
  });
});
