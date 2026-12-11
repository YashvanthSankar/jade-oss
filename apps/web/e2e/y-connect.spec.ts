import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";

// Task 35: `npx jadectl connect` against this e2e server. The CLI runs for real (HOME pointed at a temp folder) with
// --no-browser; a signed-out browser opens the link, signs in, comes back to /connect and approves. Both config files
// are written, the keys are on the Agents page, and the agent commands (next, progress, done) work with the saved key:
// the task's timeline shows the progress and the completion. Fictional data only (project Comet/CMT).
test.describe.configure({ mode: "serial" });

const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const CMT = { key: "CMT", name: "Comet", color: "#4f46e5" };
const REPO = path.resolve(__dirname, "../../..");
const BIN = path.join(REPO, "packages/jadectl/bin/jadectl.js");
const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task35");
const HOST = os.hostname().split(".")[0]!.slice(0, 64);
let home = "";
let origin = "";
let req: APIRequestContext;
let taskRef = "";

/** The CLI's environment: a temp HOME, and none of this shell's agent variables or keys. */
function cliEnv() {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k === "JADE_KEY" || k === "JADE_SERVER" || k === "XDG_CONFIG_HOME" || k === "CLAUDECODE" || /^(CODEX|CURSOR|CLAUDE)_/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, HOME: home } as unknown as NodeJS.ProcessEnv;
}
const jadectl = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { env: cliEnv(), encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test.beforeAll(async ({ playwright, baseURL }) => {
  origin = baseURL!;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "jadectl-e2e-"));
  req = await playwright.request.newContext({ baseURL: origin });
  // Self-contained: on a fresh database (this spec run alone), first-run setup makes the owner.
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: { name: "Sam", ...OWNER }, headers: { origin } })).status()).toBeLessThan(300);
  expect((await req.post("/api/v1/auth/login", { data: OWNER, headers: { origin } })).status()).toBe(204);
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  if (!projects.some((p) => p.key === CMT.key)) expect((await req.post("/api/v1/projects", { data: CMT, headers: { origin } })).status()).toBe(201);
  const t = await req.post("/api/v1/tasks", { data: { projectKey: CMT.key, title: "Add the comet tail animation", priority: 3 }, headers: { origin } });
  expect(t.status()).toBe(201);
  taskRef = ((await t.json()) as { results: { ref: string }[] }).results[0]!.ref;
});

test.afterAll(async () => {
  if (req) {
    const { agents } = (await (await req.get("/api/v1/agents")).json()) as { agents: { keyId: string; name: string; revokedAt: string | null }[] };
    for (const a of agents.filter((x) => x.name.endsWith(` on ${HOST}`) && !x.revokedAt)) await req.delete(`/api/v1/agents/${a.keyId}`, { headers: { origin } });
    const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
    const cmt = projects.find((p) => p.key === CMT.key);
    if (cmt) await req.post("/api/v1/ops", { data: { ops: [{ op: "project.archive", id: cmt.id }] }, headers: { origin } });
    await req.dispose();
  }
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

test("connect: sign in from the link, approve once, Codex and Cursor are configured; running it again is a no-op", async ({ browser }) => {
  const cli = spawn(process.execPath, [BIN, "connect", "--server", origin, "--tools", "cursor,codex", "--no-browser"], { env: cliEnv() });
  let out = "";
  let err = "";
  cli.stdout.on("data", (d) => (out += String(d)));
  cli.stderr.on("data", (d) => (err += String(d)));
  const exited = new Promise<number | null>((resolve) => cli.on("exit", resolve));
  await expect.poll(() => /Approve at: (\S+)/.exec(out)?.[1] ?? null, { timeout: 20_000 }).not.toBeNull();
  const url = /Approve at: (\S+)/.exec(out)![1]!;
  const code = /Your code:\s+(\S+)/.exec(out)![1]!;
  expect(url).toBe(`${origin}/connect?code=${code}`);

  // A browser with no session: /connect sends it to sign in, and back.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForURL(/\/login\?next=/);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/connect\?code=/);
  const card = page.getByTestId("connect-card");
  await expect(card).toContainText("Connect agents on this computer?");
  await expect(page.getByTestId("connect-host")).toContainText(`(reported by the computer): ${HOST}`);
  // Same machine, same network: the code is shown to compare, nothing to type, no warning.
  await expect(page.getByTestId("connect-code")).toHaveText(code);
  await expect(page.getByTestId("connect-other-network")).toHaveCount(0);
  await expect(card.getByRole("radio", { name: /All projects, including future ones/ })).toBeChecked();
  await expect(card.getByRole("radio", { name: /Read and write/ })).toBeChecked();
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "connect-approve-1440.png"), fullPage: true });
  await card.getByRole("radio", { name: /Chosen projects/ }).check();
  await page.screenshot({ path: path.join(SHOTS, "connect-chosen-1440.png"), fullPage: true });
  await card.getByRole("radio", { name: /All projects, including future ones/ }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(SHOTS, "connect-approve-390.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("connect-approved")).toContainText(`Codex on ${HOST}`);
  await expect(page.getByTestId("connect-approved")).toContainText(`Cursor on ${HOST}`);
  await expect(page.getByTestId("connect-approved")).not.toContainText("jade_live_");
  await page.screenshot({ path: path.join(SHOTS, "connect-approved-1440.png"), fullPage: true });

  expect(await exited, err).toBe(0);
  expect(out).toContain("Codex connected");
  expect(out).toContain("Cursor connected");
  expect(out + err).not.toMatch(/jade_live_[a-z2-7]{16}_/);
  const codex = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
  expect(codex).toContain(`[mcp_servers.jade]\nurl = "${origin}/mcp"`);
  expect(codex).toMatch(/http_headers = \{ "Authorization" = "Bearer jade_live_[a-z2-7]{16}_[A-Za-z0-9_-]{43}" \}/);
  const cursor = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
  expect(cursor.mcpServers.jade.url).toBe(`${origin}/mcp`);
  expect(cursor.mcpServers.jade.headers.Authorization).toMatch(/^Bearer jade_live_/);
  expect(fs.statSync(path.join(home, ".config", "jadectl", "credentials.json")).mode & 0o777).toBe(0o600);

  // The keys are listed on the Agents page.
  await page.goto("/agents");
  await expect(page.getByText(`Codex on ${HOST}`).first()).toBeVisible();
  // It stays on the Agents page: nothing sends the person back to /connect after sign-in.
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByText(`Cursor on ${HOST}`).first()).toBeVisible();
  await ctx.close();

  // Again: already connected, no new request.
  const again = jadectl("connect", "--server", origin, "--tools", "cursor,codex", "--no-browser");
  expect(again.code, again.err).toBe(0);
  expect(again.out).toContain("Already connected");
});

test("from another network: a warning, the code isn't shown, and it must be typed", async ({ browser }) => {
  const r = await req.post("/api/v1/connect/start", { data: { client_name: "jadectl", hostname: HOST, tools: ["claude-code"] } });
  const { user_code: code } = (await r.json()) as { user_code: string };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await ctx.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin } })).status()).toBe(204);
  const page = await ctx.newPage();
  // Every request here comes from this machine, so make the page see what a phished person would: another network.
  // The server still checks the typed code.
  await page.route("**/api/v1/connect/request?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { request: { sameNetwork: boolean } };
    body.request.sameNetwork = false;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(`/connect?code=${code}`);
  const card = page.getByTestId("connect-card");
  await expect(page.getByTestId("connect-other-network")).toContainText("This request came from a different network than yours. Only approve a command you just ran on this computer.");
  await expect(page.getByTestId("connect-code")).toHaveCount(0);
  await expect(card).not.toContainText(code);
  const approve = card.getByRole("button", { name: "Approve" });
  await expect(approve).toBeDisabled();
  await page.getByLabel("Code from your terminal").fill("BBBB-BBBB");
  await approve.click();
  await expect(card.getByRole("alert").last()).toContainText("isn't the code your terminal shows");
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "connect-other-network-1440.png"), fullPage: true });
  await page.getByLabel("Code from your terminal").fill(code.toLowerCase());
  await approve.click();
  await expect(page.getByTestId("connect-approved")).toContainText(`Claude Code on ${HOST}`);
  await ctx.close();
});

test("an agent takes the task, reports progress and finishes it; the timeline shows both", async () => {
  const next = jadectl("next", "--project", CMT.key, "--as", "codex", "--json");
  expect(next.code, next.out + next.err).toBe(0);
  expect(JSON.parse(next.out)).toMatchObject({ ok: true, task: { ref: taskRef, status: "in_progress" } });
  const progress = jadectl("progress", "Drawing the tail with a gradient", "--as", "codex");
  expect(progress.code, progress.err).toBe(0);
  const status = jadectl("status", "--as", "codex", "--json");
  expect(JSON.parse(status.out).claimed[0]).toMatchObject({ ref: taskRef, lastNote: "Drawing the tail with a gradient" });
  const live = jadectl("live", "--as", "codex");
  expect(live.out).toContain(`Live: ${origin}/p/${CMT.key}?task=${taskRef}`);
  const done = jadectl("done", "--note", "Tail animation merged in PR #7", "--as", "codex");
  expect(done.code, done.err).toBe(0);

  const task = (await (await req.get(`/api/v1/tasks/${taskRef}`)).json()) as { task: { status: string } };
  expect(task.task.status).toBe("done");
  const runs = (await (await req.get(`/api/v1/tasks/${taskRef}/runs`)).json()) as { events: { kind: string; text?: string | null; note?: string | null }[]; runs: { outcome: string | null }[] };
  expect(runs.runs[0]!.outcome).toBe("done");
  expect(JSON.stringify(runs.events)).toContain("Drawing the tail with a gradient");
  const notes = (await (await req.get(`/api/v1/tasks/${taskRef}/notes`)).json()) as { notes: { body: string }[] };
  expect(notes.notes.map((n) => n.body)).toContain("Tail animation merged in PR #7");
});
