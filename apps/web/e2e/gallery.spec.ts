import { expect, test } from "@playwright/test";

test("tapping Accept on the Offer card emits a contract tap", async ({ page }) => {
  await page.goto("/gallery");
  await page.getByRole("button", { name: "Accept $55" }).click();
  await expect(page.getByRole("list", { name: "Taps" })).toContainText(
    '{"type":"tap","cardId":"offer-1","action":"accept"}',
  );
});
