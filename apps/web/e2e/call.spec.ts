import { expect, test } from "@playwright/test";

// The internet bill replay at 40x: about 2.5 s to the first offer, 3.5 s to the summary.
test("mission → call → counter → better offer → accept → summary", async ({ page }) => {
  await page.goto("/?speed=40");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lower the internet bill at Brightwave Internet.");
  // The sample user's bills and earlier calls, and the plan of the call following the switches.
  await expect(page.getByRole("region", { name: "Your bills" }).getByRole("listitem")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "Earlier calls" })).toContainText("3 calls, 32 minutes");
  const run = page.getByRole("region", { name: "How Line will run the call" });
  await expect(run).toContainText("Won't say you'll cancel.");
  await page.getByRole("switch", { name: "Line may say I will cancel" }).click();
  await expect(run).toContainText("May say you'll cancel if the offer stays above target.");
  await page.getByRole("button", { name: "Call Brightwave Internet", exact: true }).click();
  await expect(page.getByRole("note")).toHaveText(/^Sample call · nothing is dialed\./); // a replay, not a real call

  await expect(page.getByRole("list", { name: "Menu path" })).toContainText("pressed 2 — billing");
  await page.getByRole("button", { name: "Counter $50" }).click({ timeout: 15_000 });
  await expect(page.getByText("You tapped: counter 50")).toBeVisible();
  await expect(page.getByRole("region", { name: "Call status" })).toContainText("Sample"); // still in view

  await page.getByRole("button", { name: "Accept $50" }).click({ timeout: 15_000 });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Call done. Here is what you got.", {
    timeout: 15_000,
  });
  await expect(page.getByText("BW-48213-K", { exact: true })).toBeVisible();
  await expect(page.getByRole("note")).toHaveText(/^Sample call · nothing is dialed\./);
  await expect(page.getByText("Maria, loyalty team")).toBeVisible();
});
