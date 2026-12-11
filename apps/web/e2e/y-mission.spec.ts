import fs from "node:fs";
import path from "node:path";
import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { dbUrl, E2E } from "./ports";

// Task 25: mission control in the app. Four agents on five tasks in different states (waiting on you, working,
// paused, looping, quiet), plus runs that ended (done with reported usage, handed off, expired). The person answers a
// question, pauses and resumes, hands a task to another agent, and undoes a whole run; the drawer shows the live run
// and its timeline. Self-contained and fictional (Orbit/ORB, Lumen/LUM, Home/HOM, Sam); everything it makes is
// revoked or archived at the end. Runs alone too: it does the first-run setup when the database is empty.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task25");
const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };
const PROJECTS = [
  { key: "ORB", name: "Orbit", color: "#4f46e5" },
  { key: "LUM", name: "Lumen", color: "#0e7490" },
  { key: "HOM", name: "Home", color: "#be185d" },
];
const AGENTS = {
  claude: { name: "Claude · orbit-app", projects: ["ORB"] },
  codex: { name: "Codex · orbit-app", projects: ["ORB"] },
  lumen: { name: "Claude · lumen-site", projects: ["LUM"] },
  cursor: { name: "Cursor · home-scripts", projects: ["HOM"] },
} as const;
type Agent = keyof typeof AGENTS;
// The e2e stack's database (scripts/dev.sh with DB_NAME=jade_e2e): used only to age two runs (quiet, expired).
const DB_URL = dbUrl(E2E.db);

let page: Page;
let origin: string;
let bare: APIRequestContext;
let sql: postgres.Sql;
const pid: Record<string, string> = {};
const keys: Record<string, { key: string; keyId: string }> = {};
const refs: Record<string, string> = {};
const runs: Record<string, string> = {};
const archivedBefore = new Set<string>();

const as = async (who: Agent, method: "get" | "post", url: string, data?: unknown) => {
  const r = await bare[method](`/api/v1${url}`, { headers: { authorization: `Bearer ${keys[who]!.key}` }, ...(data ? { data } : {}) });
  expect(r.ok(), `${who} ${method} ${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return r.json();
};

/** Main (or the drawer) at 1440 and 390, light and dark. Tall at 1440 so the whole page is in the picture. */
async function shoot(p: Page, name: string, target: "main" | "drawer" = "main") {
  fs.mkdirSync(SHOTS, { recursive: true });
  const hideToasts = await p.addStyleTag({ content: "[data-testid=toast]{visibility:hidden !important}" });
  await p.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll("main, main *").forEach((el) => {
      if (el.scrollTop) el.scrollTop = 0;
    });
  });
  for (const [w, h] of [
    [1440, target === "main" ? 2100 : 1000],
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
      if (target === "drawer") await p.getByTestId("run-box").evaluate((el) => el.scrollIntoView({ block: "start" }));
      if (w < 600) await p.screenshot({ path: file, fullPage: target === "main" });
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

/** Every row of the owner's change feed (to find the group that archived a project, and undo it). */
async function allChanges(req: APIRequestContext) {
  const out: { activityId: number; groupId: string; entityType: string; entityId: string }[] = [];
  let since = 0;
  for (;;) {
    const page = (await (await req.get(`/api/v1/changes?since=${since}&limit=500`)).json()) as { changes: typeof out; lastActivityId: number; hasMore: boolean };
    out.push(...page.changes);
    since = page.lastActivityId;
    if (!page.hasMore) return out;
  }
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const req = ctx.request;
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: OWNER, headers: { origin } })).status()).toBe(201);
  else expect((await req.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin } })).status()).toBe(204);

  // Orbit and Lumen may exist (archived) from the key-editing spec: bring them back for this one, archive again after.
  const listed = async () => ((await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] }).projects;
  for (const p of PROJECTS) {
    const have = (await listed()).find((x) => x.key === p.key);
    if (!have) {
      const r = await req.post("/api/v1/projects", { data: p, headers: { origin } });
      expect(r.status()).toBe(201);
      pid[p.key] = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
      continue;
    }
    pid[p.key] = have.id;
    if (have.archivedAt) {
      archivedBefore.add(have.id);
      const last = (await allChanges(req)).filter((c) => c.entityType === "project" && c.entityId === have.id).pop()!;
      expect((await req.post(`/api/v1/undo/${last.groupId}`, { data: {}, headers: { origin } })).status()).toBe(200);
    }
  }
  for (const p of PROJECTS) expect((await listed()).find((x) => x.key === p.key)?.archivedAt ?? null).toBeNull();

  for (const [id, a] of Object.entries(AGENTS)) {
    const r = await req.post("/api/v1/agents", { data: { name: a.name, projectIds: a.projects.map((k) => pid[k]) }, headers: { origin } });
    expect(r.status()).toBe(201);
    const body = (await r.json()) as { key: string; agent: { keyId: string } };
    keys[id] = { key: body.key, keyId: body.agent.keyId };
  }
  const task = async (id: string, key: string, title: string, priority = 2) => {
    const r = await req.post("/api/v1/tasks", { data: { projectId: pid[key], title, priority }, headers: { origin } });
    refs[id] = ((await r.json()) as { results: { ref: string }[] }).results[0]!.ref;
  };
  await task("login", "ORB", "Fix the login redirect loop", 3);
  await task("checklist", "ORB", "Ship the onboarding checklist");
  await task("billing", "ORB", "Move billing emails to the new sender");
  await task("notes", "ORB", "Write the release notes for 2.4", 1);
  await task("hero", "LUM", "Compress the hero images");
  await task("cdn", "LUM", "Purge the CDN cache after deploys", 1);
  await task("backup", "HOM", "Back up the photo library to the NAS");
  await task("router", "HOM", "Rotate the router logs weekly", 1);

  page = await ctx.newPage();
  bare = await request.newContext({ baseURL: origin });
  sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
});

test.afterAll(async () => {
  const req = page?.context().request;
  if (req) {
    for (const k of Object.values(keys)) await req.delete(`/api/v1/agents/${k.keyId}`, { headers: { origin } });
    const ids = Object.values(pid);
    // Archived again (Orbit and Lumen were before), so the later specs' project lists don't change.
    if (ids.length) await req.post("/api/v1/ops", { data: { ops: ids.map((id) => ({ op: "project.archive", id })) }, headers: { origin } });
    void archivedBefore;
  }
  await sql?.end();
  await bare?.dispose();
  await page?.context().close();
});

test("agents at work show up live in mission control, in every state", async () => {
  // Mission control lives on Now since the redesign (/mission redirects there).
  await page.goto("/mission");
  await expect(page).toHaveURL(/\/now$/);
  await expect(page.getByRole("heading", { name: "Now", level: 1 })).toBeVisible();

  // Ended runs first (they sort under "Ended in the last day"): one done with reported usage, one expired.
  const billing = (await as("codex", "post", `/tasks/${refs.billing}/claim`, { client: "Codex", repo: "orbit-app", branch: "chore/billing-sender" })) as { runId: string };
  runs.billing = billing.runId;
  await as("codex", "post", `/tasks/${refs.billing}/progress`, { note: "Switched the billing templates to the new sender" });
  await as("codex", "post", `/tasks/${refs.billing}/complete`, { usage: { inputTokens: 182_000, outputTokens: 9_400, costUsd: 0.71 } });
  const cdn = (await as("lumen", "post", `/tasks/${refs.cdn}/claim`, { client: "Claude Code", repo: "lumen-site" })) as { runId: string };
  runs.cdn = cdn.runId;

  // Waiting on you: Claude asks a question.
  runs.login = ((await as("claude", "post", `/tasks/${refs.login}/claim`, { client: "Claude Code", repo: "orbit-app", branch: "fix/login-redirect" })) as { runId: string }).runId;
  await as("claude", "post", `/tasks/${refs.login}/progress`, { note: "Reproduced the loop: the callback trusts ?next" });
  await as("claude", "post", `/tasks/${refs.login}/ask`, { question: "Keep the legacy /home redirect for old links, or drop it?" });
  // Working.
  runs.checklist = ((await as("codex", "post", `/tasks/${refs.checklist}/claim`, { client: "Codex", repo: "orbit-app", branch: "feat/onboarding-checklist" })) as { runId: string }).runId;
  await as("codex", "post", `/tasks/${refs.checklist}/progress`, { note: "Wiring the checklist to the profile API" });
  // Paused by the person.
  runs.hero = ((await as("lumen", "post", `/tasks/${refs.hero}/claim`, { client: "Claude Code", repo: "lumen-site", branch: "perf/hero-images" })) as { runId: string }).runId;
  await as("lumen", "post", `/tasks/${refs.hero}/progress`, { note: "Converting the hero images to AVIF" });
  // Looping: claim, release, claim, release, claim.
  for (let i = 0; i < 2; i++) {
    await as("cursor", "post", `/tasks/${refs.backup}/claim`, { client: "Cursor", repo: "home-scripts" });
    await as("cursor", "post", `/tasks/${refs.backup}/release`, { note: "rsync flags unclear" });
  }
  runs.backup = ((await as("cursor", "post", `/tasks/${refs.backup}/claim`, { client: "Cursor", repo: "home-scripts" })) as { runId: string }).runId;
  // Quiet: Cursor's other claim, with no call for 22 minutes (aged in the database; nothing else is faked).
  runs.router = ((await as("cursor", "post", `/tasks/${refs.router}/claim`, { client: "Cursor", repo: "home-scripts", branch: "main" })) as { runId: string }).runId;
  await as("cursor", "post", `/tasks/${refs.router}/progress`, { note: "Drafted the logrotate config" });

  const req = page.context().request;
  expect((await req.post(`/api/v1/runs/${runs.hero}/pause`, { headers: { origin } })).status()).toBe(200);

  // The live rows arrived over the feed (no reload). Now (redesign): "Needs you" first, then "Live agents".
  const waiting = page.getByRole("region", { name: "Needs you" });
  await expect(waiting.getByText("Keep the legacy /home redirect for old links, or drop it?")).toBeVisible();
  const running = page.getByRole("region", { name: "Live agents" });
  await expect(running.locator(`[data-run="${runs.checklist}"]`)).toContainText("Wiring the checklist to the profile API");
  await expect(running.locator(`[data-run="${runs.checklist}"] [data-state]`).first()).toHaveText("Working");
  await expect(running.locator(`[data-run="${runs.hero}"] [data-state]`).first()).toHaveText("Paused");
  await expect(running.locator(`[data-run="${runs.hero}"]`)).toContainText("Paused by");
  await expect(running.locator(`[data-run="${runs.backup}"] [data-state]`).first()).toHaveText("Looping");
  await expect(running.locator(`[data-run="${runs.backup}"]`)).toContainText("Claimed this task 3 times in 1h, releasing it each time.");
  await expect(running.locator(`[data-run="${runs.checklist}"]`)).toContainText("Codex · orbit-app");
  await expect(running.locator(`[data-run="${runs.checklist}"]`)).toContainText("@ feat/onboarding-checklist");

  // Age two runs in the database: Cursor's router run goes quiet; Lumen's CDN claim lapses and the worker expires it.
  await sql`update agent_runs set started_at = now() - interval '41 minutes', last_seen_at = now() - interval '22 minutes', lease_expires_at = now() + interval '98 minutes' where id = ${runs.router}`;
  // Claim times as a real morning would have them (only started_at: what "since the claim" shows).
  await sql`update agent_runs set started_at = now() - interval '47 minutes' where id = ${runs.login}`;
  await sql`update agent_runs set started_at = now() - interval '1 hour 12 minutes' where id = ${runs.checklist}`;
  await sql`update agent_runs set started_at = now() - interval '26 minutes' where id = ${runs.hero}`;
  await sql`update agent_runs set lease_expires_at = now() - interval '1 minute', last_seen_at = now() - interval '2 hours' where id = ${runs.cdn}`;
  await expect
    .poll(async () => (await (await req.get(`/api/v1/runs/${runs.cdn}`)).json()).run.outcome, { timeout: 75_000, intervals: [1000] })
    .toBe("expired");
  const cdnNotes = (await (await req.get(`/api/v1/tasks/${refs.cdn}/notes`)).json()) as { notes: { body: string; kind: string }[] };
  expect(cdnNotes.notes.at(-1)).toMatchObject({ kind: "system", body: "Claim by Claude · lumen-site expired after 2h with no activity. Back in the queue." });

  // The person hands Codex's release notes to Claude (API here; the UI hand-off is tested below).
  runs.notes = ((await as("codex", "post", `/tasks/${refs.notes}/claim`, { client: "Codex", repo: "orbit-app" })) as { runId: string }).runId;
  await as("codex", "post", `/tasks/${refs.notes}/progress`, { note: "Collected the merged PRs since 2.3" });
  expect((await req.post(`/api/v1/runs/${runs.notes}/handoff`, { data: { to: keys.claude!.keyId }, headers: { origin } })).status()).toBe(200);

  await page.reload();
  // Ended today (collapsed until opened) has the finished run with its reported usage; the lapsed claim needs you.
  await running.getByRole("button", { name: /^Ended today/ }).click();
  await expect(page.getByRole("list", { name: "Ended today" })).toContainText("reported 182k in · 9.4k out · $0.71");
  await expect(waiting.locator(`[data-kind="expired"][data-run="${runs.cdn}"]`)).toContainText("Claim expired");
  await expect(running.locator(`[data-run="${runs.router}"] [data-state]`).first()).toHaveText("Quiet");
  // Every live run has a lease ring that says how much is left.
  await expect(running.locator(`[data-run="${runs.checklist}"] [role="img"][aria-label^="Lease:"]`)).toBeVisible();
  // The sidebar's Inbox counts what needs you: the same list as Now's "Needs you" (here at least the question, the
  // loop and the expired claim, plus any memory to review and hand-backs that earlier specs left).
  const review = ((await (await page.context().request.get("/api/v1/memory/review")).json()) as { count: number }).count;
  await expect.poll(async () => Number(await page.getByTestId("needs-count").textContent())).toBeGreaterThanOrEqual(3 + review);
  await expect(page.getByTestId("inbox-count")).toHaveText((await page.getByTestId("needs-count").textContent())!.trim());
  await expect(page.getByTestId("mission-finding")).toContainText("agents finished 1 task");
  await page.waitForTimeout(400);
  await shoot(page, "mission");
});

test("the drawer shows the live run on top and the run in the timeline", async () => {
  await page.getByRole("region", { name: "Needs you" }).locator(`[data-kind="question"][data-run="${runs.login}"]`).getByRole("button", { name: /Fix the login redirect loop/ }).click();
  const drawer = page.getByTestId("drawer");
  const box = drawer.getByTestId("run-box");
  await expect(box).toContainText("Claude · orbit-app");
  await expect(box).toContainText("Keep the legacy /home redirect for old links, or drop it?");
  const timeline = drawer.getByTestId("timeline");
  await expect(timeline.locator('[data-kind="run-claim"]')).toContainText("Claude Code · orbit-app @ fix/login-redirect");
  await expect(timeline.locator('[data-kind="run-progress"]')).toContainText("Reproduced the loop: the callback trusts ?next");
  await expect(timeline.locator('[data-kind="run-question"]')).toContainText("Keep the legacy /home redirect");
  await box.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shoot(page, "drawer-run", "drawer");
  await page.keyboard.press("Escape");
});

test("answer a question, pause and resume, hand off and undo a whole run from mission control", async () => {
  // Answer: the run goes back to working, and the agent reads the answer on its next GET of the task.
  const waiting = page.getByRole("region", { name: "Needs you" });
  await waiting.getByLabel("Answer Claude · orbit-app").fill("Drop it; old links have redirected to /start since v2.");
  await waiting.getByRole("button", { name: "Answer" }).click();
  // The item says it was sent, then leaves.
  await expect(waiting.getByText("Sent · Claude · orbit-app reads it on its next call")).toBeVisible();
  await expect(waiting.locator(`[data-kind="question"][data-run="${runs.login}"]`)).toHaveCount(0);
  const got = (await as("claude", "get", `/tasks/${refs.login}`)) as { answer: { status: string; answer: string } };
  expect(got.answer).toMatchObject({ status: "answered", answer: "Drop it; old links have redirected to /start since v2." });

  // Pause and resume Codex: while paused, its calls about the task are refused with the paused words.
  const running = page.getByRole("region", { name: "Live agents" });
  const row = running.locator(`[data-run="${runs.checklist}"]`);
  const menu = async (r: typeof row, item: string | RegExp) => {
    await r.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await menu(row, "Pause");
  await expect(row.locator("[data-state]").first()).toHaveText("Paused");
  const refused = await bare.get(`/api/v1/tasks/${refs.checklist}`, { headers: { authorization: `Bearer ${keys.codex!.key}` } });
  expect(refused.status()).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "paused", message: `paused: stop work on ${refs.checklist} and wait; call get_task later to check` });
  await menu(row, "Resume");
  await expect(row.locator("[data-state]").first()).toHaveText("Working");

  // Hand Claude's login task to Codex from the row's menu ("Hand off to").
  const login = running.locator(`[data-run="${runs.login}"]`);
  await menu(login, "Codex · orbit-app");
  if (!(await running.getByRole("list", { name: "Ended today" }).isVisible())) await running.getByRole("button", { name: /^Ended today/ }).click();
  await expect(running.getByRole("list", { name: "Ended today" }).locator(`[data-run="${runs.login}"]`)).toContainText("Handed off to Codex · orbit-app");
  // Codex already has the checklist in progress, so that comes first; the handed-off task is in its list.
  const mine = (await as("codex", "get", "/agents/me/tasks")) as { tasks: { ref: string }[] };
  expect(mine.tasks.map((t) => t.ref)).toContain(refs.login);
  const packet = (await as("codex", "get", `/tasks/${refs.login}/resume`)) as { handoff: { body: string } };
  // The owner's name: Sam when this spec runs alone; whoever the first spec set up in a full run.
  const me = ((await (await page.context().request.get("/api/v1/auth/me")).json()) as { user?: { name: string }; name?: string });
  const owner = me.user?.name ?? me.name ?? "";
  expect(packet.handoff.body).toContain(`Handed off by ${owner} from Claude · orbit-app to Codex · orbit-app.`);
  expect(packet.handoff.body).toContain("Answer: Drop it; old links have redirected to /start since v2.");

  // Undo the whole billing run (done) from its ⋯ menu, behind a confirm: the task goes back to to do and unassigned.
  const ended = running.getByRole("list", { name: "Ended today" }).locator(`[data-run="${runs.billing}"]`);
  await menu(ended, "Undo run…");
  const confirm = page.getByRole("alertdialog", { name: "Undo this run?" });
  await expect(confirm).toContainText("Jade never touches your repo.");
  await confirm.getByRole("button", { name: "Undo run" }).click();
  await expect(confirm).toHaveCount(0);
  await expect
    .poll(async () => ((await (await page.context().request.get(`/api/v1/tasks/${refs.billing}`)).json()) as { task: { status: string; assigneeAgentKeyId: string | null } }).task)
    .toMatchObject({ status: "todo", assigneeAgentKeyId: null });
});

test("the empty state says how to connect an agent", async () => {
  // Take back every live run of this spec, then mission control has nothing live (other specs' runs ended already).
  const req = page.context().request;
  const live = ((await (await req.get("/api/v1/runs")).json()) as { live: { id: string }[] }).live;
  for (const r of live) await req.post(`/api/v1/runs/${r.id}/take-back`, { data: {}, headers: { origin } });
  await page.reload();
  const empty = page.getByTestId("now-empty");
  await expect(empty.getByText("No agent is on a task right now.")).toBeVisible();
  await expect(empty.getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "/settings/agents");
});
