import { test, expect, APIRequestContext, Page } from "@playwright/test";
import { adminContext } from "../../api/helpers/auth";
import { createCategory, createCollection, createMedia, createPost } from "../../api/helpers/fixtures";
import { loginAsAdmin } from "../helpers/auth";

const FILE_KEY = "e2e-post-leave";

test.describe("post editor: leaving with unsaved changes", () => {
  let admin: APIRequestContext;
  let collection: Awaited<ReturnType<typeof createCollection>>;
  let category: Awaited<ReturnType<typeof createCategory>>;
  let cover: Awaited<ReturnType<typeof createMedia>>;
  let spare: Awaited<ReturnType<typeof createMedia>>;
  let draft: Awaited<ReturnType<typeof createPost>>;
  let published: Awaited<ReturnType<typeof createPost>>;

  test.beforeEach(async ({ page }, testInfo) => {
    admin = await adminContext(`${FILE_KEY}-${testInfo.title.length}`);
    collection = await createCollection(admin);
    category = await createCategory(admin, { collectionId: collection.id });
    cover = await createMedia(admin);
    spare = await createMedia(admin);
    draft = await createPost(admin, { status: "Draft", title: { ru: "E2E Leave Draft" } });
    published = await createPost(admin, {
      status: "Published",
      title: { ru: "E2E Leave Published" },
      collectionId: collection.id,
      categoryId: category.id,
      posterId: cover.id,
    });
    await loginAsAdmin(page);
  });

  test.afterEach(async () => {
    await draft.cleanup();
    await published.cleanup();
    await category.cleanup();
    await collection.cleanup();
    await cover.cleanup();
    await spare.cleanup();
    await admin.dispose();
  });

  const stored = async (id: string) => (await (await admin.get(`/api/v1/posts/${id}`)).json()).data;
  const title = (page: Page) => page.getByLabel("title");
  const dialogButton = (page: Page, id: "confirm" | "cancel" | "close") => page.getByTestId(`confirm-modal-${id}`);
  const navLink = (page: Page, href: string) => page.locator(`a[href="${href}"]:visible`).first();
  const countSaves = (page: Page): string[] => {
    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT") saves.push(request.url());
    });
    return saves;
  };
  // Through the list, so that Back has an in-app page to return to.
  const openFromList = async (page: Page, id: string) => {
    await navLink(page, `/admin/posts/${id}`).click();
    await expect(title(page)).toHaveValue(/E2E Leave/);
  };

  test("a draft is saved on the way out through a link, without asking", async ({ page }) => {
    await openFromList(page, draft.id);
    await title(page).fill("E2E Leave Draft changed");
    await navLink(page, "/admin/media").click();

    await page.waitForURL(/\/admin\/media$/);
    await expect(page.getByText("draft_saved")).toBeVisible();
    await expect(dialogButton(page, "confirm")).toHaveCount(0);
    expect((await stored(draft.id)).title.ru).toBe("E2E Leave Draft changed");
    expect((await stored(draft.id)).status).toBe("Draft");
  });

  test("a change of photos alone is saved by the browser's Back, which lands on the list", async ({ page }) => {
    await openFromList(page, draft.id);
    await page.getByText("add_media").click();
    await page.getByTestId(`media-option-${spare.id}`).click();
    await page.getByText("confirm_selection").click();
    await expect(page.getByTestId(`media-tile-${spare.id}`)).toBeVisible();
    await page.goBack();

    await page.waitForURL(/\/admin\/posts$/);
    await expect.poll(async () => (await stored(draft.id)).media.length).toBe(1);
    expect((await stored(draft.id)).posterId).toBe(spare.id);
  });

  test("nothing changed, or changed back: one Back leaves and nothing is sent", async ({ page }) => {
    const saves = countSaves(page);
    await openFromList(page, published.id);
    await page.goBack();
    await page.waitForURL(/\/admin\/posts$/);

    await openFromList(page, draft.id);
    await title(page).fill("E2E Leave Draft!");
    await title(page).fill("E2E Leave Draft");
    await page.goBack();
    await page.waitForURL(/\/admin\/posts$/);
    expect(saves).toEqual([]);
  });

  test("a published post asks: stay keeps the text, leaving without saving keeps the post", async ({ page }) => {
    const saves = countSaves(page);
    await openFromList(page, published.id);
    await title(page).fill("E2E Leave Published changed");

    await navLink(page, "/admin/media").click();
    await dialogButton(page, "close").click();
    await expect(title(page)).toHaveValue("E2E Leave Published changed");
    expect(page.url()).toContain(published.id);

    await navLink(page, "/admin/media").click();
    await dialogButton(page, "cancel").click();
    await page.waitForURL(/\/admin\/media$/);
    expect(saves).toEqual([]);
    expect((await stored(published.id)).title.ru).toBe("E2E Leave Published");
  });

  test("a published post asks on Back too: stay, then update and leave", async ({ page }) => {
    await openFromList(page, published.id);
    await title(page).fill("E2E Leave Published updated");

    await page.goBack();
    await dialogButton(page, "close").click();
    expect(page.url()).toContain(published.id);

    await page.goBack();
    await dialogButton(page, "confirm").click();
    await page.waitForURL(/\/admin\/posts$/);
    expect((await stored(published.id)).title.ru).toBe("E2E Leave Published updated");
    expect((await stored(published.id)).status).toBe("Published");
  });

  test("closing or reloading a changed published post gets the browser's own prompt", async ({ page }) => {
    await openFromList(page, published.id);
    await title(page).fill("E2E Leave Published reload");
    const prompt = page.waitForEvent("dialog");
    void page.evaluate(() => window.location.reload()).catch(() => {});
    const dialog = await prompt;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await expect(title(page)).toHaveValue("E2E Leave Published reload");
  });

  test("signing out saves a changed draft first", async ({ page }) => {
    await openFromList(page, draft.id);
    await title(page).fill("E2E Leave Draft signed out");
    await page.locator("button[data-leaves-page]:visible").click();

    await page.waitForURL(/\/admin\/login/);
    expect((await stored(draft.id)).title.ru).toBe("E2E Leave Draft signed out");
  });
});
