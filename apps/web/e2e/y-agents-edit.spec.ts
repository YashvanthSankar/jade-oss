import fs from "node:fs";
import path from "node:path";
import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

// Task 17b (Ruling 47): the owner edits an agent key's projects on the Agents page, and the same key then reaches
// the new project over REST, with nothing to paste again. Also: the curl example names a project by its key, each
// row says what the key can see, and a key for all projects reaches a project made after it.
// Self-contained and fictional: it makes its own projects (Orbit, Lumen, Later) and keys, and archives and revokes
// them at the end. Runs after x-motion.spec.ts.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task17b");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const NAME = "Claude · orbit-app";
const ALL_NAME = "Claude · all my work";
const ORB = { key: "ORB", name: "Orbit", color: "#4f46e5" };
const LUM = { key: "LUM", name: "Lumen", color: "#0e7490" };
/** Made after the all-projects key. */
const LATER = { key: "LTR", name: "Later", color: "#4d7c0f" };
const FICTIONAL = [ORB, LUM, LATER];
const projectIds: Record<string, string> = {};
let page: Page;
let origin: string;
let agent: APIRequestContext;
let key = "";
const made: string[] = [];

/**
 * Screenshots of the main panel only (the sidebar lists the earlier specs' seed projects). For the shot alone, rows,
 * project choices and project chips that aren't this spec's own are hidden, then shown again: the shots show only
 * fictional data.
 */
async function shoot(p: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const ours = { names: [NAME, ALL_NAME], keys: ["INB", ...FICTIONAL.map((x) => x.key)], projects: FICTIONAL.map((x) => x.name) };
  await p.evaluate((o) => {
    const hide = (el: Element) => {
      (el as HTMLElement).dataset.shotHidden = "1";
      (el as HTMLElement).style.display = "none";
    };
    document.querySelectorAll("main tr[data-key]").forEach((tr) => {
      if (!o.names.some((n) => tr.textContent?.includes(n))) hide(tr);
    });
    document.querySelectorAll("main form label").forEach((l) => {
      if (l.querySelector("input[type=checkbox]") && !o.projects.some((n) => l.textContent?.includes(n))) hide(l);
    });
    document.querySelectorAll("main [data-testid=can-see] > span").forEach((chip) => {
      if (!o.keys.includes((chip.textContent ?? "").trim())) hide(chip);
    });
  }, ours);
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
      await p.locator("main").screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`) });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
    document.querySelectorAll<HTMLElement>("[data-shot-hidden]").forEach((el) => {
      el.style.display = "";
      delete el.dataset.shotHidden;
    });
  });
}

const asAgent = (method: "get" | "post", url: string, data?: unknown) =>
  agent[method](url, { headers: { authorization: `Bearer ${key}` }, ...(data ? { data } : {}) });

/** Makes a fictional project (the e2e database is fresh on every run, so it isn't there yet). */
async function ensureProject(req: APIRequestContext, p: { key: string; name: string; color: string }) {
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  const have = projects.find((x) => x.key === p.key);
  if (have) {
    expect(have.archivedAt, `${p.key} is archived`).toBeNull();
    return have.id;
  }
  const r = await req.post("/api/v1/projects", { data: p, headers: { origin } });
  expect(r.status()).toBe(201);
  return ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const req = ctx.request;
  expect((await req.post("/api/v1/auth/login", { data: OWNER, headers: { origin } })).status()).toBe(204);
  // The two projects this test moves the key between.
  for (const p of [ORB, LUM]) projectIds[p.key] = await ensureProject(req, p);
  page = await ctx.newPage();
  agent = await request.newContext({ baseURL: origin });
});

test.afterAll(async () => {
  const req = page?.context().request;
  if (req) {
    if (made.length) await req.post("/api/v1/ops", { data: { ops: made.map((id) => ({ op: "task.delete", id })) }, headers: { origin } });
    const { agents } = (await (await req.get("/api/v1/agents")).json()) as { agents: { keyId: string; name: string; revokedAt: string | null }[] };
    for (const a of agents.filter((x) => (x.name === NAME || x.name === ALL_NAME) && !x.revokedAt)) await req.delete(`/api/v1/agents/${a.keyId}`, { headers: { origin } });
    // Archived again, so the later specs' project lists don't change.
    const ids = Object.values(projectIds);
    if (ids.length) await req.post("/api/v1/ops", { data: { ops: ids.map((id) => ({ op: "project.archive", id })) }, headers: { origin } });
  }
  await agent?.dispose();
  await page?.context().close();
});

test("a new key's curl example names its project by key, and its row says what it can see", async () => {
  await page.goto("/settings/agents");
  await page.getByRole("button", { name: /^(New key|Create a key for Claude Code)$/ }).click();
  const form = page.getByRole("form", { name: "New agent key" });
  await form.getByLabel("Name").fill(NAME);
  await form.getByRole("checkbox", { name: /Orbit/ }).check();
  await form.getByRole("button", { name: "Create key" }).click();
  const reveal = page.getByRole("region", { name: "Your new key" });
  key = (await reveal.getByTestId("agent-key").innerText()).trim();
  await expect(reveal).toContainText(`"projectKey":"ORB"`);
  await expect(reveal).not.toContainText("projectId");
  await reveal.getByRole("button", { name: "I've copied it" }).click();

  const row = page.locator("tr").filter({ hasText: NAME });
  await expect(row.getByTestId("can-see")).toHaveText("ORB");
  await expect(row.getByTestId("can-see")).toHaveAttribute("aria-label", "Can see: ORB");
  await expect(row.getByTestId("scopes")).toHaveText("tasks:read tasks:write");

  // The key can't reach LUM yet.
  const projects = (await (await asAgent("get", "/api/v1/projects")).json()) as { projects: { key: string }[] };
  expect(projects.projects.map((p) => p.key)).toEqual(["ORB"]);
  expect((await asAgent("post", "/api/v1/tasks", { projectKey: "LUM", title: "Not yet" })).status()).toBe(404);
});

test("Edit adds a project; the same key reaches it on its next request", async () => {
  const row = page.locator("tr").filter({ hasText: NAME });
  await row.getByRole("button", { name: `Edit ${NAME}` }).click();
  const form = page.getByRole("form", { name: `Edit ${NAME}` });
  await expect(form.getByLabel("Name")).toHaveValue(NAME);
  await expect(form.getByRole("checkbox", { name: /Orbit/ })).toBeChecked();
  await expect(form.getByRole("radio", { name: "Read and write" })).toHaveAttribute("aria-checked", "true");
  // Nothing changed yet.
  await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(0);
  await form.getByRole("checkbox", { name: /Lumen/ }).check();
  await shoot(page, "agents-edit");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toHaveCount(0);
  await expect(row.getByTestId("can-see")).toHaveText(/ORB\s*LUM/);
  await expect(row.getByTestId("can-see")).toHaveAttribute("aria-label", "Can see: ORB, LUM");
  await shoot(page, "agents-can-see");

  // Same key, no reconnect: it now sees LUM and can add a task there by its key.
  const projects = (await (await asAgent("get", "/api/v1/projects")).json()) as { projects: { key: string }[] };
  expect(projects.projects.map((p) => p.key).sort()).toEqual(["LUM", "ORB"]);
  const res = await asAgent("post", "/api/v1/tasks", { projectKey: "LUM", title: "Hello from my widened agent" });
  expect(res.status()).toBe(201);
  made.push(((await res.json()) as { results: { id: string }[] }).results[0]!.id);

  // Read only, then the key can't write any more (next request).
  await row.getByRole("button", { name: `Edit ${NAME}` }).click();
  const again = page.getByRole("form", { name: `Edit ${NAME}` });
  await again.getByRole("radio", { name: "Read only" }).click();
  await again.getByRole("button", { name: "Save changes" }).click();
  await expect(again).toHaveCount(0);
  await expect(row.getByTestId("scopes")).toHaveText("tasks:read");
  await expect(row).toContainText("Read only");
  expect((await asAgent("post", "/api/v1/tasks", { projectKey: "LUM", title: "No more writes" })).status()).toBe(403);
  expect((await asAgent("get", "/api/v1/tasks")).status()).toBe(200);
});

test("a key for all projects sees a project made after it, and says so on its row (Task 17b)", async () => {
  const req = page.context().request;
  await page.goto("/settings/agents");
  await page.getByRole("button", { name: /^(New key|Create a key for Claude Code)$/ }).click();
  const form = page.getByRole("form", { name: "New agent key" });
  await form.getByLabel("Name").fill(ALL_NAME);
  await form.getByRole("radio", { name: "All projects" }).click();
  await expect(form.getByTestId("all-projects-help")).toContainText("including ones made later");
  await expect(form.getByRole("checkbox", { name: /Orbit/ })).toHaveCount(0);
  await shoot(page, "agents-all-projects-form");
  await form.getByRole("button", { name: "Create key" }).click();
  const reveal = page.getByRole("region", { name: "Your new key" });
  const allKey = (await reveal.getByTestId("agent-key").innerText()).trim();
  // The curl example names a real project by its key, not the Inbox.
  await expect(reveal).toContainText(/"projectKey":"[A-Z][A-Z0-9]{1,4}"/);
  await expect(reveal).not.toContainText(`"projectKey":"INB"`);
  await reveal.getByRole("button", { name: "I've copied it" }).click();

  const row = page.locator("tr").filter({ hasText: ALL_NAME });
  await expect(row.getByTestId("all-projects")).toHaveText("All your projects");
  await expect(row.getByTestId("can-see")).toHaveAttribute("aria-label", "Can see: all your projects");

  const keysOf = async () =>
    ((await (await agent.get("/api/v1/projects", { headers: { authorization: `Bearer ${allKey}` } })).json()) as { projects: { key: string }[] }).projects.map((p) => p.key);
  expect(await keysOf()).toEqual(expect.arrayContaining(["INB", "ORB", "LUM"]));
  expect(await keysOf()).not.toContain(LATER.key);

  // A project made after the key: the same key reaches it on its next request.
  projectIds[LATER.key] = await ensureProject(req, LATER);
  expect(await keysOf()).toContain(LATER.key);
  const res = await agent.post("/api/v1/tasks", { headers: { authorization: `Bearer ${allKey}` }, data: { projectKey: LATER.key, title: "Hello from an all-projects key" } });
  expect(res.status()).toBe(201);
  made.push(((await res.json()) as { results: { id: string }[] }).results[0]!.id);
  await page.reload();
  await expect(row.getByTestId("can-see")).toContainText(LATER.key);
  await shoot(page, "agents-all-projects-row");
});
