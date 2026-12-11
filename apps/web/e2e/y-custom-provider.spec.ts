import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Task 14b (Ruling 38): OpenRouter and Custom (OpenAI-compatible) providers in Settings, and Test connection.
// Runs after y-ask-agents-settings.spec.ts (which ends with no key). The API answers with its scripted test
// model (JADE_AI_MOCK=1): a key containing "reject" gets a provider-style 401, so Test connection shows
// the clean error without any real provider or key.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task14b");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const REJECTED_KEY = "sk-or-e2e-reject-not-real-0000";
const FINE_KEY = "sk-or-e2e-fine-not-real-1111";
let page: Page;
let origin: string;

async function shoot(p: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await p.setViewportSize({ width: w, height: h });
    for (const theme of ["light", "dark"] as const) {
      await p.evaluate((t) => {
        localStorage.setItem("jade-theme", t);
        if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
        else document.documentElement.removeAttribute("data-theme");
      }, theme);
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`), fullPage: true });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
  });
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await ctx.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin } });
  expect(res.status()).toBe(204);
  await ctx.request.delete("/api/v1/ai/key", { headers: { origin } });
  page = await ctx.newPage();
});

test.afterAll(async () => {
  await page?.context().request.delete("/api/v1/ai/key", { headers: { origin } });
  await page?.context().close();
});

const field = (name: string) => page.getByLabel(name, { exact: true });

test("Settings: the Base URL shows for Custom, is preset for OpenRouter, and is hidden for the others", async () => {
  await page.goto("/settings/ai");
  await expect(page.getByTestId("ai-status")).toHaveText("Not set up");
  await expect(page.getByTestId("base-url-row")).toHaveCount(0);
  await page.getByRole("radio", { name: "OpenRouter" }).click();
  await expect(page.getByTestId("base-url-preset")).toHaveText("https://openrouter.ai/api/v1");
  await expect(field("Base URL")).toHaveCount(0);
  await expect(page.getByText("Pick one that supports tool calls.")).toBeVisible();
  await expect(field("Model")).toHaveAttribute("placeholder", /anthropic\/claude-sonnet-5-5/);
  await page.getByRole("radio", { name: "Custom" }).click();
  await expect(field("Base URL")).toBeVisible();
  await expect(field("Base URL")).toHaveAttribute("placeholder", "https://api.together.xyz/v1");
  await expect(page.getByText("It must support tool calls")).toBeVisible();
  await page.getByRole("radio", { name: "Google" }).click();
  await expect(page.getByTestId("base-url-row")).toHaveCount(0);
});

test("Custom: an internal base URL is refused with a plain reason, and nothing is saved", async () => {
  await page.goto("/settings/ai");
  await page.getByRole("radio", { name: "Custom" }).click();
  await field("Base URL").fill("https://169.254.169.254/v1");
  await field("Model").fill("meta-llama/Llama-3.3-70B-Instruct-Turbo");
  await field("API key").fill(FINE_KEY);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("form").getByRole("alert").first()).toContainText("private or internal address");
  await expect(page.getByTestId("ai-status")).toHaveText("Not set up");
  // Test connection on the unsaved form gets the same answer, inline.
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByTestId("ai-test-result")).toContainText("private or internal address");
  await shoot(page, "settings-custom-refused");
});

test("OpenRouter: the owner saves a fake key, sees the hint, and Test connection reports a clean error", async () => {
  await page.goto("/settings/ai");
  await page.getByRole("radio", { name: "OpenRouter" }).click();
  await field("Model").fill("anthropic/claude-sonnet-5-5");
  await field("API key").fill(REJECTED_KEY);
  const save = page.getByRole("button", { name: "Save" });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByTestId("key-hint")).toHaveText("••••0000");
  await expect(page.getByTestId("ai-status")).toHaveText("OpenRouter · anthropic/claude-sonnet-5-5");
  const testBtn = page.getByRole("button", { name: "Test connection" });
  await testBtn.click();
  const result = page.getByTestId("ai-test-result");
  await expect(result).toHaveText("Your OpenRouter key was rejected. Check the key and try again.");
  await expect(result).toHaveAttribute("role", "alert");
  expect(await page.content()).not.toContain(REJECTED_KEY);
  await shoot(page, "settings-openrouter-error");
  // Editing the form clears the old result.
  await field("Model").fill("openai/gpt-5");
  await expect(result).toHaveCount(0);
});

test("OpenRouter: with a working key Test connection says Connected, testing the unsaved key without saving it", async () => {
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: "Replace" }).click();
  await field("API key").fill(FINE_KEY);
  await page.getByRole("button", { name: "Test connection" }).click(); // the unsaved key, not saved
  await expect(page.getByTestId("ai-test-result")).toHaveText("Connected · anthropic/claude-sonnet-5-5");
  await expect(page.getByTestId("ai-test-result")).toHaveAttribute("role", "status");
  const ai = (await (await page.context().request.get("/api/v1/ai")).json()) as Record<string, unknown>;
  expect(ai).toMatchObject({ provider: "openrouter", keyHint: "0000", baseUrl: null }); // still the saved key
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("key-hint")).toHaveText("••••1111");
  await shoot(page, "settings-openrouter-ok");
});
