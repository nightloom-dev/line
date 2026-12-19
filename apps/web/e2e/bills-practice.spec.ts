import { expect, test } from "@playwright/test";

const practiceNote = /^Practice · AI operator, no phone\./;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA"); // YYYY-MM-DD, local

// The practice log at 40x reaches each card within 0.3 s and its result about 0.2 s after the last tap.
test("add a bill → Renegotiate → Practice → result card → open the share link", async ({ page, browser }) => {
  await page.goto("/?speed=40");
  await page.getByRole("button", { name: "Bills" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your bills, soonest promo end first.");

  const form = page.getByRole("complementary", { name: "Add a bill" });
  await form.getByLabel("Name").fill("Internet 500");
  await form.getByLabel("Provider").fill("Brightwave Internet");
  await form.getByLabel("Monthly price, $").fill("89");
  await form.getByLabel("Promo ends").fill(inDays(12));
  await form.getByLabel("Phone (optional)").fill("(212) 555-0147");
  await form.getByRole("button", { name: "Add bill" }).click();

  const bill = page.getByRole("article", { name: "Internet 500, Brightwave Internet" });
  await expect(bill).toContainText("$89/mo");
  await expect(page.getByRole("list", { name: "Bills" })).toContainText("promo ends in 12 days");
  await page.reload(); // kept in this browser
  await page.getByRole("button", { name: "Bills" }).click();
  await bill.getByRole("button", { name: "Renegotiate" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Renegotiate Internet 500 at Brightwave Internet.");
  await expect(page.getByText("Promo ends in 12 days", { exact: true })).toBeVisible(); // the plan's note
  // The Mission lists the saved bills now, not the sample user's: this one, marked as this mission.
  await expect(page.getByRole("region", { name: "Your bills" }).getByRole("listitem")).toHaveText([/^Brightwave Internet.*This mission$/]);
  await expect(page.getByRole("region", { name: "Earlier calls" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Text", exact: true })).toBeEnabled(); // the bill has a phone
  await page.getByRole("button", { name: "Practice", exact: true }).click();

  await expect(page.getByRole("note")).toHaveText(practiceNote);
  await expect(page.getByRole("region", { name: "Call status" })).toContainText("Practice");
  // Earlier cards stay on the line, disabled: tap the current one.
  for (const name of ["Counter $55", "Mention leverage", "Accept $55"]) await page.getByRole("button", { name, disabled: false }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("$89 down to $55. In 3 moves.");
  const card = page.getByRole("article", { name: "Practice result" });
  await expect(card).toContainText("$408 a year");
  await expect(page.getByRole("note")).toHaveText(practiceNote);
  await card.getByRole("button", { name: "Share" }).click();
  const link = await page.getByLabel("Share link").inputValue();
  expect(link).toMatch(/\/#practice-result\?from=89&to=55&moves=3$/);

  // Someone else opens the link: the result, read-only, and a way to try it.
  const other = await browser.newPage();
  await other.goto(link);
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("Someone got $89 down to $55. Your turn.");
  await expect(other.getByRole("article", { name: "Practice result" })).toContainText("$408 a year");
  await expect(other.getByRole("button", { name: "Share" })).toHaveCount(0);
  await other.getByRole("button", { name: "Try it yourself" }).click();
  await expect(other.getByRole("note")).toHaveText(practiceNote);
  await expect(other.getByRole("region", { name: "Call status" })).toBeVisible();
  await other.close();
});
