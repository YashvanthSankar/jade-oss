import fs from "node:fs";
import path from "node:path";
import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

// Task 24: project memory and checkpoints in the app. An agent works a task part-way (note, gotcha, a proposed rule,
// checkpoint) and the person sees it live: the Memory tab, Needs review (Keep with Undo), the drawer's timeline with
// the last checkpoint, and "Copy resume prompt". The person adds, edits, archives and imports entries.
// Self-contained and fictional: its own project (Orbit, key ORBIT) and keys, archived and revoked at the end.
// Runs alone too: it does the first-run setup when the database is empty.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task24");
const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };
const PROJECT = { key: "ORBIT", name: "Orbit", color: "#4f46e5" };
const A = "Claude · orbit-app";
const B = "Codex · orbit-app";

let page: Page;
let origin: string;
let bare: APIRequestContext;
let projectId = "";
const keys: Record<string, string> = {};
let ref = "";

const as = (who: string, method: "get" | "post", url: string, data?: unknown) =>
  bare[method](`/api/v1${url}`, { headers: { authorization: `Bearer ${keys[who]}` }, ...(data ? { data } : {}) });

/** The main panel (and the drawer when open) at 1440 and 390, light and dark. The sidebar lists other specs' seed projects, so it is left out. */
async function shoot(p: Page, name: string, target: "main" | "drawer" = "main") {
  fs.mkdirSync(SHOTS, { recursive: true });
  // A toast left over from the last step would cover the page: leave it out of the pictures.
  const hideToasts = await p.addStyleTag({ content: "[data-testid=toast]{visibility:hidden !important}" });
  if (target === "main") {
    await p.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll("main, main *").forEach((el) => {
        if (el.scrollTop) el.scrollTop = 0;
      });
    });
  }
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
      await p.waitForTimeout(350);
      const file = path.join(SHOTS, `${name}-${w}-${theme}.png`);
      // On a phone the sidebar is a closed sheet: the viewport shows only the header and this page.
      if (w < 600 && target === "main") await p.screenshot({ path: file });
      else await (target === "drawer" ? p.getByTestId("drawer") : p.locator("main")).screenshot({ path: file });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
  });
  await hideToasts.evaluate((el) => el.parentNode?.removeChild(el));
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const req = ctx.request;
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: OWNER, headers: { origin } })).status()).toBe(201);
  else expect((await req.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin } })).status()).toBe(204);
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  const have = projects.find((x) => x.key === PROJECT.key);
  if (have) projectId = have.id;
  else {
    const r = await req.post("/api/v1/projects", { data: PROJECT, headers: { origin } });
    expect(r.status()).toBe(201);
    projectId = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
  }
  for (const name of [A, B]) {
    const r = await req.post("/api/v1/agents", { data: { name, projectIds: [projectId] }, headers: { origin } });
    expect(r.status()).toBe(201);
    keys[name] = ((await r.json()) as { key: string }).key;
  }
  const t = await req.post("/api/v1/tasks", {
    data: { projectId, title: "Fix the login redirect loop", description: "Users bounce between /login and /home after the OAuth callback.", priority: 3 },
    headers: { origin },
  });
  ref = ((await t.json()) as { results: { ref: string }[] }).results[0]!.ref;
  page = await ctx.newPage();
  bare = await request.newContext({ baseURL: origin });
});

test.afterAll(async () => {
  const req = page?.context().request;
  if (req) {
    const { agents } = (await (await req.get("/api/v1/agents")).json()) as { agents: { keyId: string; name: string; revokedAt: string | null }[] };
    for (const a of agents.filter((x) => (x.name === A || x.name === B) && !x.revokedAt)) await req.delete(`/api/v1/agents/${a.keyId}`, { headers: { origin } });
    if (projectId) await req.post("/api/v1/ops", { data: { ops: [{ op: "project.archive", id: projectId }] }, headers: { origin } });
  }
  await bare?.dispose();
  await page?.context().close();
});

test("an agent's memory, proposed rule and checkpoint show up live; Needs review approves the rule with Undo", async () => {
  await page.goto(`/p/${PROJECT.key}/memory`);
  await expect(page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Memory" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("No memory yet.")).toBeVisible();

  // Agent A works the task part-way.
  expect((await as(A, "post", `/tasks/${ref}/claim`)).status()).toBe(200);
  expect((await as(A, "post", `/tasks/${ref}/notes`, { text: "Reproduced: the callback reads a stale ?next param." })).status()).toBe(201);
  const gotcha = await as(A, "post", `/projects/${PROJECT.key}/memory`, {
    kind: "gotcha",
    text: "The OAuth callback must read next from the signed state, never from the query string.",
    task: ref,
    links: ["https://git.example.com/orbit/app/pull/41"],
  });
  expect(gotcha.status()).toBe(201);
  expect((await as(A, "post", `/projects/${PROJECT.key}/memory`, { kind: "rule", text: "Run npm run lint before every commit." })).status()).toBe(201);
  expect((await as(A, "post", `/projects/${PROJECT.key}/memory`, { kind: "where", text: "Auth code lives in apps/api/src/auth; tests sit next to it." })).status()).toBe(201);
  expect(
    (
      await as(A, "post", `/tasks/${ref}/checkpoint`, {
        done: "Found the cause: auth/callback.ts trusts ?next. Wrote a failing test.",
        next: "Read next from the signed state in auth/callback.ts, then make callback.test.ts pass.",
        files: ["auth/callback.ts", "auth/callback.test.ts"],
      })
    ).status(),
  ).toBe(201);

  // Live over the feed: no reload.
  const list = page.getByTestId("memory-list");
  await expect(list.getByText("The OAuth callback must read next from the signed state")).toBeVisible({ timeout: 10_000 });
  const gotchaRow = page.getByTestId("memory-entry").filter({ hasText: "signed state" });
  await expect(gotchaRow).toContainText(A);
  await expect(gotchaRow).toContainText(ref);
  await expect(gotchaRow).toContainText("PR #41");
  const ruleRow = page.getByTestId("memory-entry").filter({ hasText: "npm run lint" });
  await expect(ruleRow).toContainText("Rule waiting for approval");
  // The sidebar's Inbox counts it (memory to review is part of what needs you).
  const runs = (await (await page.context().request.get("/api/v1/runs")).json()) as { live: { state: string; loopFlag: unknown }[]; recent: { outcome: string | null }[] };
  // What else needs you: questions, loops and claims that expired (no spec before this one hands those out again).
  const need = runs.live.filter((r) => r.state === "waiting_on_you" || r.loopFlag).length + runs.recent.filter((r) => r.outcome === "expired").length;
  await expect(page.getByTestId("inbox-count")).toHaveText(String(1 + need));
  await expect(page.locator("main")).toContainText("1 waits for you");
  await shoot(page, "memory");

  // Inbox (was Needs review): Keep approves the rule; Undo puts it back; Keep again.
  await page.getByLabel("Navigation").getByRole("link", { name: /^Inbox/ }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  // The Inbox (redesign): a list with a detail pane. Select the rule; the detail says why it waits.
  const item = page.getByTestId("inbox-item").filter({ hasText: "npm run lint" });
  await item.click();
  const detail = page.getByRole("region", { name: "Rule to review" });
  await expect(detail).toContainText(`${A} proposed this rule`);
  await shoot(page, "review");
  await detail.getByRole("button", { name: /^Keep rule/ }).click();
  await expect(item).toHaveCount(0);
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(item).toBeVisible();
  // A keeps the selected rule from the keyboard.
  await item.click();
  await page.keyboard.press("a");
  await expect(item).toHaveCount(0);
  // Now agents get it: B's next task carries it in the pack, with A's checkpoint.
  const next = (await (await as(B, "get", "/agents/me/next?includeUnassigned=true")).json()) as { task: { ref: string } | null; memory: { entries: { text: string }[] } };
  // The task is still A's (in progress), so B has nothing assigned and nothing free.
  expect(next.task).toBeNull();
  expect((await as(A, "post", `/tasks/${ref}/release`, { note: "Out of session budget; checkpoint saved." })).status()).toBe(200);
  const nextB = (await (await as(B, "get", "/agents/me/next?includeUnassigned=true")).json()) as {
    task: { ref: string };
    checkpoint: { data: { next: string } };
    memory: { entries: { text: string }[] };
  };
  expect(nextB.task.ref).toBe(ref);
  expect(nextB.checkpoint.data.next).toContain("Read next from the signed state");
  expect(nextB.memory.entries.map((e) => e.text)).toEqual(expect.arrayContaining(["Run npm run lint before every commit.", "The OAuth callback must read next from the signed state, never from the query string."]));
});

test("the drawer shows the timeline and the last checkpoint; Copy resume prompt copies a paste-ready prompt", async () => {
  await page.goto(`/p/${PROJECT.key}?task=${ref}`);
  const drawer = page.getByTestId("drawer");
  await expect(drawer).toBeVisible();
  const cp = drawer.getByTestId("last-checkpoint");
  await expect(cp).toContainText(`by ${A}`);
  await expect(cp).toContainText("Found the cause: auth/callback.ts trusts ?next.");
  await expect(cp).toContainText("Read next from the signed state in auth/callback.ts");
  await expect(drawer.getByRole("list", { name: "Notes" })).toContainText("Reproduced: the callback reads a stale ?next param.");
  await expect(drawer.getByRole("list", { name: "Notes" })).toContainText("Out of session budget; checkpoint saved.");
  // The description stayed the person's text.
  await expect(drawer.getByLabel("Description")).toHaveValue("Users bounce between /login and /home after the OAuth callback.");

  await drawer.getByLabel("Add a note").fill("Sam: keep the old param working for one release.");
  await drawer.getByLabel("Add a note").press("Enter");
  await expect(drawer.getByRole("list", { name: "Notes" })).toContainText("keep the old param working");
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(drawer.getByRole("list", { name: "Notes" })).not.toContainText("keep the old param working");
  await page.getByTestId("toast").getByRole("button", { name: "Redo" }).click();
  await expect(drawer.getByRole("list", { name: "Notes" })).toContainText("keep the old param working");

  await drawer.getByRole("button", { name: "Copy resume prompt" }).click();
  await expect(page.getByText("Resume prompt copied")).toBeVisible();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain(`Resume ${ref}: Fix the login redirect loop`);
  expect(prompt).toContain("Next: Read next from the signed state in auth/callback.ts, then make callback.test.ts pass.");
  expect(prompt).toContain("The OAuth callback must read next from the signed state");
  expect(prompt).toContain('Continue from "Next".');
  await drawer.locator("[data-testid=timeline]").scrollIntoViewIfNeeded();
  await shoot(page, "drawer-timeline", "drawer");
  await page.keyboard.press("Escape");
});

test("a person adds, edits and archives entries with Undo; Import splits pasted text into drafts; Copy as CLAUDE.md", async () => {
  await page.goto(`/p/${PROJECT.key}/memory`);
  const composer = page.getByLabel("New memory entry");
  await page.getByLabel("Kind of entry").selectOption("decision");
  await composer.fill("We keep sessions in Postgres, not Redis: one server, one store.");
  await composer.press("Enter");
  const row = page.getByTestId("memory-entry").filter({ hasText: "sessions in Postgres" });
  await expect(row).toBeVisible();
  await expect(row).toContainText("You");
  await expect(page.locator("section[aria-label=Decisions]")).toContainText("sessions in Postgres");

  // A near-copy isn't saved until the person says so.
  await composer.fill("We keep sessions in Postgres, not in Redis: one server, one store!");
  await composer.press("Enter");
  await expect(page.getByText("Already saved:")).toBeVisible();
  await page.locator("main").getByRole("button", { name: "Cancel" }).click();
  await composer.fill("");

  // Edit in place, then Undo.
  await row.hover();
  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Entry text").fill("We keep sessions in Postgres (not Redis) so there is one store to back up.");
  await page.getByLabel("Entry text").press("Enter");
  await expect(page.getByTestId("memory-entry").filter({ hasText: "one store to back up" })).toBeVisible();
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("memory-entry").filter({ hasText: "one server, one store." })).toBeVisible();

  // Archive, then it is under Archived.
  const again = page.getByTestId("memory-entry").filter({ hasText: "one server, one store." });
  await again.hover();
  await again.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByTestId("memory-entry").filter({ hasText: "one server, one store." })).toHaveCount(0);
  await page.getByRole("button", { name: "Archived" }).click();
  await expect(page.getByTestId("memory-entry").filter({ hasText: "one server, one store." })).toContainText("Archived");
  await page.getByRole("button", { name: "Current" }).click();

  // Import: split, leave one out, save the rest in one change.
  await page.getByRole("button", { name: "Import" }).click();
  const panel = page.getByTestId("memory-import");
  await panel.getByLabel("Text to import").fill(
    [
      "# Orbit",
      "",
      "## Rules",
      "- Never push to main; open a pull request.",
      "- Keep PRs under 400 lines.",
      "",
      "## Where things are",
      "- Deploy: `infra/deploy.sh` from a clean tree.",
      "",
      "## Gotchas",
      "- The e2e suite needs port 3101 free.",
      "- The staging token is ghp_abcdefghijklmnopqrstuvwxyz0123456789AB",
    ].join("\n"),
  );
  await panel.getByRole("button", { name: "Split into entries" }).click();
  await expect(panel.getByTestId("memory-draft")).toHaveCount(5);
  await expect(panel.getByTestId("memory-draft").filter({ hasText: "Left out: looks like a GitHub token" })).toHaveCount(1);
  await panel.getByRole("checkbox", { name: /Keep PRs under 400 lines/ }).uncheck();
  await shoot(page, "import");
  await panel.getByRole("button", { name: "Save 3 entries" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator("section[aria-label=Rules]")).toContainText("Never push to main; open a pull request.");
  await expect(page.locator("main")).not.toContainText("Keep PRs under 400 lines");
  await expect(page.locator("main")).not.toContainText("ghp_");

  await page.getByRole("button", { name: /Copy as CLAUDE\.md/ }).click();
  await expect(page.getByText("Copied as CLAUDE.md")).toBeVisible();
  const md = await page.evaluate(() => navigator.clipboard.readText());
  expect(md).toMatch(/^# Orbit \(ORBIT\): project memory/);
  expect(md).toContain("## Rules\n\n");
  expect(md).toContain("- Never push to main; open a pull request.");
  expect(md).toContain("(from ORBIT-1 · PR #41)");

  // Search narrows across kinds.
  await page.getByLabel("Search memory").fill("deploy");
  await expect(page.getByTestId("memory-entry")).toHaveCount(1);
  await expect(page.getByTestId("memory-entry")).toContainText("infra/deploy.sh");
  await page.getByLabel("Search memory").fill("");
  await expect(page.getByTestId("memory-entry").first()).toBeVisible();
  await shoot(page, "memory-full");
});
