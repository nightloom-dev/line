import { expect, test } from "@playwright/test";

// Against the demo data (no tools service in the e2e). At 4x the demo calls end within 2.5 s.
test("mission → scout first → tiles → table → tap a row → live call", async ({ page }) => {
  await page.goto("/?speed=4");
  await page.getByRole("button", { name: "Scout first" }).click();
  await page.getByRole("button", { name: "Find places" }).click();
  await expect(page.getByRole("note")).toContainText("Demo data");
  await page.getByRole("checkbox", { name: /Cascade Fiber/ }).check();
  await page.getByRole("checkbox", { name: /Northline Cable/ }).check();
  await page.getByRole("checkbox", { name: /Metro Fiber Co/ }).check();
  await page.getByRole("button", { name: "Call 3 places" }).click();

  const tiles = page.getByRole("list", { name: "Calls" }).getByRole("listitem");
  await expect(tiles).toHaveCount(3);
  await expect(tiles.filter({ hasText: "Cascade Fiber" })).toContainText(/Dialing|Live/);
  await expect(tiles.filter({ hasText: "Metro Fiber Co" })).toContainText("No answer", { timeout: 10_000 });

  const rows = page.getByRole("region", { name: "Compare" }).getByRole("row");
  await expect(rows).toHaveCount(4, { timeout: 10_000 }); // header + three calls
  await expect(rows.nth(1)).toContainText("Cascade Fiber");
  await expect(rows.nth(1)).toContainText("$45");
  await expect(rows.nth(1)).toContainText("Demo data");

  await rows.nth(2).click(); // Northline Cable, $60
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Northline Cable, dialing…");
  await expect(page.getByRole("region", { name: "Call status" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Menu path" })).toContainText("pressed 2 — billing", { timeout: 10_000 });
});
