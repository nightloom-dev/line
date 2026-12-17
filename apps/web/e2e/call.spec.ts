import { expect, test } from "@playwright/test";

// The internet bill replay at 40x: about 2.5 s to the first offer, 3.5 s to the summary.
test("mission → call → counter → better offer → accept → summary", async ({ page }) => {
  await page.goto("/?speed=40");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lower the internet bill at Brightwave Internet.");
  await page.getByRole("button", { name: "Call" }).click();
  await expect(page.getByRole("note")).toHaveText(/^Sample call · nothing is dialed\./); // a replay, not a real call

  await expect(page.getByRole("list", { name: "Menu path" })).toContainText("pressed 2 — billing");
  await page.getByRole("button", { name: "Counter $50" }).click({ timeout: 15_000 });
  await expect(page.getByText("You tapped: counter 50")).toBeVisible();
  await expect(page.getByRole("region", { name: "Call status" })).toContainText("Sample, nothing dialed"); // still in view

  await page.getByRole("button", { name: "Accept $50" }).click({ timeout: 15_000 });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Call done. Here is what you got.", {
    timeout: 15_000,
  });
  await expect(page.getByText("BW-48213-K", { exact: true })).toBeVisible();
  await expect(page.getByRole("note")).toHaveText(/^Sample call · nothing is dialed\./);
  await expect(page.getByText("Maria, loyalty team")).toBeVisible();
});
