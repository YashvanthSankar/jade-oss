import { createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { WebhookEvent } from "../lib/api";
import { eventsLabel } from "../lib/webhooks";

// Task 17 (Ruling 43): outgoing webhooks. The owner adds a webhook in Settings pointing at a receiver on
// 127.0.0.1 (allowed in dev and test only), copies the secret shown once, changes a task, and the worker
// (run by scripts/dev.sh) delivers it: the receiver checks the signature with the same code as infra/README.md,
// and the delivery log shows a 2xx. Then Send test, turning the hook off (nothing more arrives) and delete.
// Runs after y-take-tasks.spec.ts on the same stack.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task17");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
let page: Page;
let origin: string;
let server: Server;
let hookUrl: string;
let secret = "";
const received: { headers: IncomingHttpHeaders; raw: string }[] = [];

/** The verify function from infra/README.md, as a receiver would write it. */
function verify(sec: string, header: string | string[] | undefined, rawBody: string, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header ?? "").split(",").map((p) => p.trim().split("=", 2)));
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const want = createHmac("sha256", sec).update(`${t}.${rawBody}`).digest();
  const got = Buffer.from(parts.v1, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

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
      await p.waitForTimeout(300);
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
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push({ headers: req.headers, raw });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jade-hook`;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  expect((await ctx.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin } })).status()).toBe(204);
  // A clean slate: no webhooks from an earlier run of this stack.
  const { webhooks } = (await (await ctx.request.get("/api/v1/webhooks")).json()) as { webhooks: { id: string }[] };
  for (const h of webhooks) await ctx.request.delete(`/api/v1/webhooks/${h.id}`, { headers: { origin } });
  page = await ctx.newPage();
});

test.afterAll(async () => {
  await page?.context().close();
  await new Promise((r) => server?.close(r));
});

const newTask = async (title: string) => {
  const req = page.context().request;
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  const p = projects.find((x) => !x.archivedAt)!;
  const r = await req.post("/api/v1/tasks", { data: { projectId: p.id, title }, headers: { origin } });
  expect(r.status()).toBe(201);
  return ((await r.json()) as { results: { id: string; ref: string }[] }).results[0]!;
};

test("the owner adds a webhook and sees its secret once", async () => {
  await page.goto("/settings/webhooks");
  const section = page.getByRole("region", { name: "Webhooks" });
  await expect(section).toBeVisible();
  await expect(section.getByText("No webhooks yet.")).toBeVisible();
  await section.getByRole("button", { name: "New webhook" }).click();
  const form = page.getByRole("form", { name: "New webhook" });
  await expect(form.getByRole("button", { name: "Add webhook" })).toBeDisabled();
  // A private address is refused by the server with its plain reason.
  await form.getByLabel("URL").fill("https://169.254.169.254/latest");
  await form.getByRole("button", { name: "Add webhook" }).click();
  await expect(form.getByRole("alert")).toContainText("private or internal address");
  await form.getByLabel("URL").fill(hookUrl);
  await form.getByRole("button", { name: "Add a header" }).click();
  await form.getByLabel("Header name").fill("X-Receiver-Token");
  await form.getByLabel("Header value").fill("rx-e2e-token");
  await shoot(page, "webhooks-create");
  await form.getByRole("button", { name: "Add webhook" }).click();

  const reveal = page.getByRole("region", { name: "Signing secret" });
  await expect(reveal).toBeVisible();
  secret = (await reveal.getByTestId("webhook-secret").innerText()).trim();
  expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  await reveal.getByRole("button", { name: "Copy secret" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  await shoot(page, "webhooks-secret");
  await reveal.getByRole("button", { name: "Done" }).click();
  await expect(reveal).toHaveCount(0);

  const row = section.locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("127.0.0.1");
  await expect(row).toContainText("Task created, Task completed, Task deleted, Given to an agent");
  await expect(row).toContainText("Sends X-Receiver-Token");
  // Shown once: after a reload the secret is nowhere on the page or in the API.
  await page.reload();
  await expect(page.getByRole("region", { name: "Webhooks" }).locator("tbody tr")).toHaveCount(1);
  expect(await page.content()).not.toContain(secret);
  const list = await (await page.context().request.get("/api/v1/webhooks")).text();
  expect(list).not.toContain(secret);
  expect(list).not.toContain("rx-e2e-token");
});

test("a task change is delivered, signed, and logged with a 2xx", async () => {
  const before = received.length;
  const t = await newTask("Webhook e2e task");
  await expect.poll(() => received.length, { timeout: 15_000 }).toBeGreaterThan(before);
  const got = received.find((r) => r.headers["jade-event"] === "task.created" && r.raw.includes(t.ref))!;
  expect(got).toBeTruthy();
  expect(got.headers["user-agent"]).toBe("Jade-Webhooks/1");
  expect(got.headers["x-receiver-token"]).toBe("rx-e2e-token");
  expect(got.headers["content-type"]).toBe("application/json");
  expect(verify(secret, got.headers["jade-signature"], got.raw)).toBe(true);
  expect(verify("whsec_wrong", got.headers["jade-signature"], got.raw)).toBe(false);
  const body = JSON.parse(got.raw) as { id: string; event: string; task: { ref: string; title: string; project: { key: string } }; actor: { type: string } };
  expect(body).toMatchObject({ event: "task.created", task: { ref: t.ref, title: "Webhook e2e task" }, actor: { type: "user" } });
  expect(got.headers["jade-delivery"]).toBe(body.id);

  const section = page.getByRole("region", { name: "Webhooks" });
  await page.reload();
  await expect(section.getByTestId("last-delivery")).toHaveText("204 OK");
  await section.getByRole("button", { name: "Deliveries for 127.0.0.1" }).click();
  const log = page.getByTestId("delivery-log");
  await expect(log).toBeVisible();
  const first = log.getByTestId("delivery").first();
  await expect(first).toHaveAttribute("data-status", "delivered");
  await expect(first).toContainText("Task created");
  await expect(first).toContainText("Delivered · 204 OK");
  await expect(first).toContainText("1 attempt");
  await shoot(page, "webhooks-log");
  await page.keyboard.press("Escape");
  await expect(log).toHaveCount(0);
});

test("Send test delivers a signed webhook.test", async () => {
  const before = received.length;
  const section = page.getByRole("region", { name: "Webhooks" });
  await section.getByRole("button", { name: "Send test" }).click();
  await expect(section.getByRole("status")).toContainText("Test delivered · 204 OK");
  await expect.poll(() => received.length).toBe(before + 1);
  const got = received.at(-1)!;
  expect(got.headers["jade-event"]).toBe("webhook.test");
  expect(verify(secret, got.headers["jade-signature"], got.raw)).toBe(true);
  await shoot(page, "webhooks-list");
});

test("Edit changes events and the header in place: same hook, same secret (Task 17b)", async () => {
  const section = page.getByRole("region", { name: "Webhooks" });
  const id = ((await (await page.context().request.get("/api/v1/webhooks")).json()) as { webhooks: { id: string }[] }).webhooks[0]!.id;
  await section.getByRole("button", { name: "Edit the webhook for 127.0.0.1" }).click();
  const form = page.getByRole("form", { name: "Edit the webhook for 127.0.0.1" });
  await expect(form.getByLabel("URL")).toHaveValue(hookUrl);
  await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
  // Task deleted is on and Task updated off: the form explains how restores arrive.
  await expect(form.getByTestId("restore-hint")).toContainText("A restore from the Trash is sent as Task updated");
  await expect(form.getByTestId("kept-header")).toContainText("X-Receiver-Token");
  await form.getByRole("checkbox", { name: /Task updated/ }).check();
  await expect(form.getByTestId("restore-hint")).toHaveCount(0);
  // Task 24: notes, checkpoints and release reasons are their own event, off by default.
  await expect(form.getByRole("checkbox", { name: /Note added/ })).not.toBeChecked();
  await form.getByRole("checkbox", { name: /Note added/ }).check();
  await form.getByRole("button", { name: "Remove" }).click();
  await shoot(page, "webhooks-edit");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toHaveCount(0);
  const row = section.locator("tbody tr");
  await expect(row).not.toContainText("Sends X-Receiver-Token");
  const hooks = ((await (await page.context().request.get("/api/v1/webhooks")).json()) as { webhooks: { id: string; headerName: string | null; events: WebhookEvent[] }[] }).webhooks;
  expect(hooks).toHaveLength(1);
  // Every task event and Note added, but not the memory events (Task 28): the row lists them, not "All events".
  expect(hooks[0]!.events).toEqual(expect.arrayContaining(["task.updated", "task.deleted", "task.note_added"]));
  await expect(row).toContainText(eventsLabel(hooks[0]!.events));
  await expect(row).toContainText("Task updated");
  await expect(row).toContainText("Note added");
  expect(hooks[0]).toMatchObject({ id, headerName: null });
  // The secret didn't change: the next delivery still verifies with it.
  const before = received.length;
  await section.getByRole("button", { name: "Send test" }).click();
  await expect.poll(() => received.length).toBe(before + 1);
  expect(verify(secret, received.at(-1)!.headers["jade-signature"], received.at(-1)!.raw)).toBe(true);
  expect(received.at(-1)!.headers["x-receiver-token"]).toBeUndefined();
});

test("turned off, it sends nothing; deleted (with a confirm), it is gone", async () => {
  const section = page.getByRole("region", { name: "Webhooks" });
  const toggle = section.getByRole("switch", { name: /webhook for 127\.0\.0\.1/ });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  // Off means no tests either (Task 17b): the button is disabled and the API says 409.
  await expect(section.getByRole("button", { name: "Send test" })).toBeDisabled();
  const hookId = ((await (await page.context().request.get("/api/v1/webhooks")).json()) as { webhooks: { id: string }[] }).webhooks[0]!.id;
  expect((await page.context().request.post(`/api/v1/webhooks/${hookId}/test`, { headers: { origin } })).status()).toBe(409);
  const before = received.length;
  await newTask("Sent nowhere");
  await page.waitForTimeout(2500); // the worker polls every 500 ms in dev
  expect(received.length).toBe(before);

  await section.getByRole("button", { name: "Delete the webhook for 127.0.0.1" }).click();
  const ask = section.getByRole("group", { name: "Delete the webhook for 127.0.0.1" });
  await expect(ask).toContainText("Nothing more is sent");
  await ask.getByRole("button", { name: "Delete" }).click();
  await expect(section.locator("tbody tr")).toHaveCount(0);
  await expect(section.getByText("No webhooks yet.")).toBeVisible();
  expect(((await (await page.context().request.get("/api/v1/webhooks")).json()) as { webhooks: unknown[] }).webhooks).toHaveLength(0);
});
