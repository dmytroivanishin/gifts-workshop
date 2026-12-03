import { APIRequestContext, Page } from "@playwright/test";

// The editor always works on an existing post: the list button creates a placeholder draft first.
// Tests do the same through the API. The caller deletes the returned id.
export async function openNewPostEditor(page: Page, admin: APIRequestContext): Promise<string> {
  const response = await admin.post("/api/v1/posts/placeholder");
  if (!response.ok()) throw new Error(`placeholder failed (${response.status()})`);
  const id = (await response.json()).data.id as string;
  await page.goto(`/admin/posts/${id}`);
  return id;
}
