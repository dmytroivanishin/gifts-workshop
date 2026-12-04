import type { Page } from "@playwright/test";

// Removes one image the way a selection is removed: tick it, then the trash button in the toolbar.
export async function deleteMediaCard(page: Page, id: string): Promise<void> {
  await page.getByTestId(`media-select-${id}`).click();
  await page.getByTestId("bulk-delete-button").click();
  await page.getByTestId("confirm-modal-confirm").click();
}
