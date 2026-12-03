import type { Page } from "@playwright/test";

// A media card has no delete button of its own: one image is removed the same way as many, by ticking it
// and using the trash button in the toolbar.
export async function deleteMediaCard(page: Page, id: string): Promise<void> {
  await page.getByTestId(`media-select-${id}`).click();
  await page.getByTestId("bulk-delete-button").click();
  await page.getByTestId("confirm-modal-confirm").click();
}
