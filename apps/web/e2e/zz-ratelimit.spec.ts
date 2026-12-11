import path from "node:path";
import { expect, test } from "@playwright/test";

// Runs last (files run in name order): it locks the owner's sign-in for a while, which would break
// any spec after it that needs to log in.
const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task11");
const OWNER = { email: "sam@example.com" };

test("too many wrong passwords shows the wait", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  const pw = page.getByLabel("Password");
  for (let i = 0; i < 8; i++) {
    await pw.fill(`wrong ${i}`);
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login")),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    if (res.status() === 429) break;
  }
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(/^Too many tries\. Try again in \d+ s\.$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
  await page.screenshot({ path: path.join(SHOTS, "login-1440-light-ratelimited.png") });
});
