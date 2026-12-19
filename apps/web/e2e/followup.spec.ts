import { expect, test } from "@playwright/test";

// The email routes of the tools API are mocked at the network edge; the app runs as it is. The stock check
// replay at 40x is about 1 s.
test("summary → follow up by email → preview → send → receipt", async ({ page }) => {
  const requests: { path: string; body: unknown }[] = [];
  await page.route("**/api/tools/email/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    requests.push({ path, body });
    await route.fulfill({
      json: path.endsWith("/preview")
        ? { from: "line@agentmail.example", ...body }
        : { messageId: "msg-1", receipt: { source: "Email (AgentMail)", tool: "agentmail /send-messages", costUsd: 0.001 } },
    });
  });

  await page.goto("/?sample=stock-check&speed=40");
  await page.getByRole("button", { name: "Call Riverside Cycles", exact: true }).click();
  await page.getByRole("button", { name: "12-speed, $89" }).click({ timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Call done. Here is what you got.", { timeout: 15_000 });

  await page.getByRole("button", { name: "Email the confirmation" }).click();
  const panel = page.getByRole("region", { name: "Follow-up email" });
  await panel.getByLabel("To", { exact: true }).fill("sam@riverside.example");
  await panel.getByRole("button", { name: "Preview" }).click();
  await expect(panel.getByText("line@agentmail.example")).toBeVisible();
  await expect(panel.locator("pre")).toContainText("- Held until 6 pm today under Alex");
  expect(requests.map((r) => r.path)).toEqual(["/api/tools/email/preview"]);

  await panel.getByRole("button", { name: "Send email" }).click();
  await expect(panel.getByText("Email sent.")).toBeVisible();
  await expect(panel.getByText("Email (AgentMail)")).toBeVisible();
  await expect(panel.getByText("$0.001")).toBeVisible();
  expect(requests.map((r) => r.path)).toEqual(["/api/tools/email/preview", "/api/tools/email/send"]);
  // The previewed email, plus the request id that makes a repeated send go out once.
  expect(requests[1]!.body).toEqual({ ...(requests[0]!.body as object), requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});
