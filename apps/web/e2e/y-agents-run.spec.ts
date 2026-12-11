import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

// Redesign Task 6: one agent run on its own page. A working run (claim, progress, a checkpoint) is opened from Now;
// the header shows its state and lease; the primary action follows the state (Pause, then Resume); Undo run in the ⋯
// menu asks first; the timeline lists the claim and the checkpoint. Fictional (Orbit/ORB); the key is revoked after.
test.describe.configure({ mode: "serial" });

const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };
let page: Page;
let origin: string;
let bare: APIRequestContext;
let key = { key: "", keyId: "" };
let runId = "";
let projectId = "";
let wasArchived = false;

const as = async (method: "get" | "post", url: string, data?: unknown) => {
  const r = await bare[method](`/api/v1${url}`, { headers: { authorization: `Bearer ${key.key}` }, ...(data ? { data } : {}) });
  expect(r.ok(), `${method} ${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return r.json();
};

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const req = ctx.request;
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: OWNER, headers: { origin } })).status()).toBe(201);
  else expect((await req.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin } })).status()).toBe(204);
  const projects = ((await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] }).projects;
  const orb = projects.find((p) => p.key === "ORB");
  if (!orb) {
    const r = await req.post("/api/v1/projects", { data: { key: "ORB", name: "Orbit", color: "#4f46e5" }, headers: { origin } });
    projectId = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
  } else {
    projectId = orb.id;
    if (orb.archivedAt) {
      wasArchived = true;
      const ch = (await (await req.get("/api/v1/changes?since=0&limit=500")).json()) as { changes: { groupId: string; entityType: string; entityId: string }[] };
      const last = ch.changes.filter((c) => c.entityType === "project" && c.entityId === orb.id).pop()!;
      expect((await req.post(`/api/v1/undo/${last.groupId}`, { data: {}, headers: { origin } })).status()).toBe(200);
    }
  }
  const made = await req.post("/api/v1/agents", { data: { name: "Codex · orbit-app", projectIds: [projectId] }, headers: { origin } });
  const body = (await made.json()) as { key: string; agent: { keyId: string } };
  key = { key: body.key, keyId: body.agent.keyId };
  const t = await req.post("/api/v1/tasks", { data: { projectId, title: "Split the API client by resource" }, headers: { origin } });
  const ref = ((await t.json()) as { results: { ref: string }[] }).results[0]!.ref;
  page = await ctx.newPage();
  bare = await request.newContext({ baseURL: origin });
  runId = ((await as("post", `/tasks/${ref}/claim`, { client: "Codex", repo: "orbit-app", branch: "refactor/api-client" })) as { runId: string }).runId;
  await as("post", `/tasks/${ref}/progress`, { note: "Users and billing clients split" });
  await as("post", `/tasks/${ref}/checkpoint`, { done: "Users and billing clients split, tests pass", next: "Split the admin client" });
});

test.afterAll(async () => {
  const req = page?.context().request;
  if (req) {
    await req.post(`/api/v1/runs/${runId}/take-back`, { data: {}, headers: { origin } }).catch(() => {});
    await req.delete(`/api/v1/agents/${key.keyId}`, { headers: { origin } });
    if (wasArchived) await req.post(`/api/v1/projects/${projectId}/archive`, { headers: { origin } });
  }
  await bare?.dispose();
  await page?.context().close();
});

test("a working run opens from Now; Pause becomes Resume; Undo run asks first; the timeline has the claim and the checkpoint", async () => {
  await page.goto("/now");
  const row = page.getByRole("region", { name: "Live agents" }).locator(`[data-run="${runId}"]`);
  await row.getByRole("link", { name: /Split the API client by resource/ }).click();
  await expect(page).toHaveURL(new RegExp(`/agents/runs/${runId}$`));
  await expect(page.getByRole("heading", { level: 1, name: /Split the API client by resource/ })).toBeVisible();
  const meta = page.getByTestId("run-meta");
  await expect(meta.locator("[data-state]").first()).toHaveText("Working");
  await expect(page.getByRole("region", { name: "Run" }).getByRole("img", { name: /^Lease: / })).toBeVisible();
  await expect(page.getByTestId("lease-text")).toHaveText(/^Claim .* left$/);

  // The timeline: the claim, the progress line, the checkpoint, and "now".
  const tl = page.getByTestId("run-timeline");
  await expect(tl.locator('[data-kind="claim"]')).toContainText("Claimed");
  await expect(tl.locator('[data-kind="checkpoint"]')).toContainText("Checkpoint 1");
  await expect(tl.locator('[data-kind="checkpoint"]')).toContainText("Users and billing clients split, tests pass");
  await expect(tl.locator('[data-kind="now"]')).toContainText("Working");

  // One primary action by state: Pause while it works, Resume once paused (P does the same).
  await page.getByRole("button", { name: /^Pause/ }).click();
  await expect(meta.locator("[data-state]").first()).toHaveText("Paused");
  await expect(page.getByRole("button", { name: /^Resume/ })).toBeVisible();
  await expect(page.getByTestId("lease-text")).toContainText("the lease is held");
  await page.locator("body").click({ position: { x: 600, y: 860 } });
  await page.keyboard.press("p");
  await expect(meta.locator("[data-state]").first()).toHaveText("Working");

  // ⋯ → Undo run… asks first; Cancel leaves the run alone.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Undo run…" }).click();
  const dlg = page.getByRole("alertdialog", { name: "Undo this run?" });
  await expect(dlg).toContainText("Commits on refactor/api-client stay in git");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(dlg).toHaveCount(0);
  await expect(meta.locator("[data-state]").first()).toHaveText("Working");

  // Agents lists it under Live, and History has the 7-day table.
  await page.getByRole("link", { name: "Agents", exact: true }).first().click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByRole("region", { name: "Live runs" }).locator(`[data-run="${runId}"]`)).toBeVisible();
  await page.getByRole("tab", { name: /^History/ }).click();
  await expect(page).toHaveURL(/\/agents\?tab=history$/);
  await expect(page.getByRole("region", { name: "The last 7 days" })).toContainText("Codex · orbit-app");
});
