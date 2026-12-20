import { expect, test } from "@playwright/test";

const sampleNote = /^Sample call · nothing is dialed\./;

// Against the demo data (no tools service in the e2e). At 4x the demo calls end within 2.5 s, and the
// stock-check replay reaches its card about 6 s after the row tap.
test("mission → scout first → tiles → table → tap a row → sample call → summary", async ({ page }) => {
  await page.goto("/?sample=stock-check&speed=4");
  await page.getByRole("button", { name: "Scout", exact: true }).click();
  await page.getByRole("button", { name: "Find places" }).click();
  await expect(page.getByRole("note")).toContainText("Demo data");
  await page.getByRole("checkbox", { name: /Riverside Cycles/ }).check();
  await page.getByRole("checkbox", { name: /Hill Street Bikes/ }).check();
  await page.getByRole("checkbox", { name: /Northside Bicycle Co/ }).check();
  await page.getByRole("button", { name: "Call 3 places" }).click();

  const tiles = page.getByRole("list", { name: "Calls" }).getByRole("listitem");
  await expect(tiles).toHaveCount(3);
  await expect(tiles.filter({ hasText: "Riverside Cycles" })).toContainText(/Dialing|Live/);
  await expect(tiles.filter({ hasText: "Northside Bicycle Co" })).toContainText("No answer", { timeout: 10_000 });

  const rows = page.getByRole("region", { name: "Compare" }).getByRole("row");
  await expect(rows).toHaveCount(4, { timeout: 10_000 }); // header + three calls
  await expect(rows.nth(1)).toContainText("Riverside Cycles");
  await expect(rows.nth(1)).toContainText("$89");
  await expect(rows.nth(1)).toContainText("Demo data");
  await expect(rows.nth(2)).toContainText("$92");

  await rows.nth(1).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Riverside Cycles, ringing…");
  await expect(page.getByRole("note")).toHaveText(sampleNote); // the row starts a sample, not a real call
  await page.getByRole("button", { name: "12-speed, $89" }).click({ timeout: 15_000 });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Call done. Here is what you got.", { timeout: 15_000 });
  await expect(page.getByRole("note")).toHaveText(sampleNote);
});
