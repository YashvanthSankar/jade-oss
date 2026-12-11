import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { seedPrototype, type Seeded } from "./seed";

// Task 16 (Ruling 42): agents take tasks. The owner gives a task to an agent in the drawer, the agent
// claims it over REST and the row says "Claude is working" live and after a reload, and the Agents page
// offers the CLAUDE.md lines to copy. Runs after y-custom-provider.spec.ts on the same stack.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task16");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const RELAY = "Get the Courier API key";
let page: Page;
let origin: string;
let seeded: Seeded;

const row = (p: Page, title: string) => p.getByTestId("task-row").filter({ hasText: title });
const drawer = (p: Page) => p.getByRole("dialog", { name: /^Task / });
const api = async (p: Page, ref: string) => ((await (await p.context().request.get(`/api/v1/tasks/${ref}`)).json()) as { task: Record<string, unknown> }).task;

async function shoot(p: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await p.evaluate((t) => {
      localStorage.setItem("jade-theme", t);
      if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
      else document.documentElement.removeAttribute("data-theme");
    }, theme);
    await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(SHOTS, `${name}-1440-${theme}.png`) });
  }
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
  });
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const req = ctx.request;
  expect((await req.post("/api/v1/auth/login", { data: OWNER, headers: { origin } })).status()).toBe(204);
  page = await ctx.newPage();
  // A clean slate: no tasks, earlier keys revoked, then the prototype's data with a "Claude" key on Unsung.
  const { tasks } = (await (await req.get("/api/v1/tasks?includeDone=true")).json()) as { tasks: { id: string }[] };
  if (tasks.length) expect((await req.post("/api/v1/ops", { data: { ops: tasks.map((t) => ({ op: "task.delete", id: t.id })) }, headers: { origin } })).ok()).toBeTruthy();
  const { agents } = (await (await req.get("/api/v1/agents")).json()) as { agents: { keyId: string; revokedAt: string | null }[] };
  for (const a of agents.filter((x) => !x.revokedAt)) await req.delete(`/api/v1/agents/${a.keyId}`, { headers: { origin } });
  seeded = await seedPrototype(req, origin);
});

test.afterAll(async () => {
  await page?.context().close();
});

test("the drawer gives a task to an agent that can reach its project; the row shows the agent", async () => {
  await page.goto("/p/UNS");
  const r = row(page, RELAY);
  await expect(r.locator(".av")).toHaveClass(/\by\b/);
  await r.getByRole("button", { name: RELAY }).click();
  const d = drawer(page);
  const picker = d.getByLabel("Assignee");
  await expect(picker.locator("option")).toHaveText(["No one", /^You \(/, "Claude"]);
  await picker.selectOption({ label: "Claude" });
  await expect(d).toContainText("Claude");
  await expect(r.locator(".av")).toHaveClass(/\bc\b/);
  await expect(r.locator(".av")).toHaveAttribute("title", "Claude");
  await expect(r.getByTestId("agent-marker")).toHaveCount(0); // assigned, not started
  await expect.poll(async () => (await api(page, seeded.refs[RELAY]!)).assigneeAgentKeyId).toBe(seeded.agentKeyId);
  expect((await api(page, seeded.refs[RELAY]!)).assigneeUserId).toBeNull();
  await shoot(page, "drawer-assigned-to-agent");
  await page.keyboard.press("Escape");

  // Claude's key reaches Unsung only: a Prism task doesn't offer it.
  await page.goto("/p/PRM");
  await row(page, "Send beta invite batch 3").getByRole("button", { name: "Send beta invite batch 3" }).click();
  await expect(drawer(page).getByLabel("Assignee").locator("option")).toHaveText(["No one", /^You \(/]);
  await page.keyboard.press("Escape");
});

test("the agent claims over REST: 'Claude is working' arrives live and survives a reload; release clears it", async () => {
  await page.goto("/p/UNS");
  const r = row(page, RELAY);
  await expect(r).toBeVisible();
  const ref = seeded.refs[RELAY]!;
  const claimed = (await seeded.agent("post", `/tasks/${ref}/claim`, {})) as { task: { status: string; assigneeAgentKeyId: string }; groupId: string };
  expect(claimed.task).toMatchObject({ status: "in_progress", assigneeAgentKeyId: seeded.agentKeyId });
  await expect(r.getByTestId("agent-marker")).toHaveText("Claude is working", { timeout: 3000 });
  await shoot(page, "row-claude-is-working");

  await page.reload();
  await expect(row(page, RELAY).getByTestId("agent-marker")).toHaveText("Claude is working");
  // The board card says it too.
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByTestId("board-card").filter({ hasText: RELAY }).getByTestId("agent-marker")).toHaveText("Working");
  await page.getByRole("button", { name: "List", exact: true }).click();

  // Another claim by the same key changes nothing; release hands it back with the note.
  expect(((await seeded.agent("post", `/tasks/${ref}/claim`, {})) as { groupId: string | null }).groupId).toBeNull();
  await seeded.agent("post", `/tasks/${ref}/release`, { note: "Needs the Relay dashboard login" });
  await page.goto("/p/UNS");
  await expect(row(page, RELAY).getByTestId("agent-marker")).toHaveCount(0);
  const after = await api(page, ref);
  expect(after).toMatchObject({ status: "todo", assigneeAgentKeyId: null });
  // The note goes on the task's timeline (Task 24), never into the description.
  expect(after.description).not.toContain("Needs the Relay dashboard login");
  const { notes } = (await (await page.context().request.get(`/api/v1/tasks/${ref}/notes`)).json()) as { notes: { body: string; author: { name: string } }[] };
  expect(notes.at(-1)).toMatchObject({ body: "Needs the Relay dashboard login", author: { name: "Claude" } });
});

test("quick-add: new tasks are unassigned; @claude gives one to the agent; an unknown @name assigns nobody", async () => {
  await page.goto("/p/UNS");
  const qa = page.getByLabel("Add a task");
  const chips = page.locator("#quick-add-chips");

  await qa.fill("Check the release notes");
  await qa.press("Enter");
  const plain = row(page, "Check the release notes");
  await expect(plain).toBeVisible();
  await expect(plain.locator(".av")).toHaveCount(0); // the empty slot
  await expect.poll(async () => ((await api(page, (await plain.locator(".mono").first().innerText()).trim())) as { assigneeUserId: string | null }).assigneeUserId).toBeNull();

  await qa.fill("@claude fix login");
  await expect(chips.locator('[data-chip="assignee"]')).toHaveText("CClaude");
  await shoot(page, "quick-add-at-claude");
  await qa.press("Enter");
  const fix = row(page, "Fix login");
  await expect(fix.locator(".av")).toHaveAttribute("title", "Claude");
  const ref = (await fix.locator(".mono").first().innerText()).trim();
  await expect.poll(async () => (await api(page, ref)).assigneeAgentKeyId).toBe(seeded.agentKeyId);
  expect((await api(page, ref)).assigneeUserId).toBeNull();

  await qa.fill("ping the lawyer @bob");
  await expect(chips.locator('[data-chip="assignee-unknown"]')).toHaveText("No agent named bob");
  await qa.press("Enter");
  // An @word that names no agent stays in the title (Task 16 follow-up).
  const ping = row(page, "Ping the lawyer @bob");
  await expect(ping).toBeVisible();
  await expect(ping.locator(".av")).toHaveCount(0);

  await qa.fill("@me call the bank");
  await expect(chips.locator('[data-chip="assignee"]')).toContainText("You");
  await qa.press("Enter");
  await expect(row(page, "Call the bank").locator(".av")).toHaveClass(/\by\b/);
});

test("the Agents page offers the CLAUDE.md lines to copy", async () => {
  await page.goto("/settings/agents");
  const section = page.getByRole("region", { name: "Add to the repo's CLAUDE.md" });
  await expect(section).toBeVisible();
  await expect(section.getByTestId("claude-md-snippet")).toContainText("Call `next_task`");
  await section.getByRole("button", { name: "Copy CLAUDE.md snippet" }).click();
  await expect(section.getByRole("button", { name: "CLAUDE.md snippet copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^## Jade\n/);
  expect(copied).toContain("`claim_task`");
  expect(copied).toContain("`release_task`");
  expect(copied).toContain("when you're asked to work on Jade tasks");
  expect(copied).not.toContain("jade_live_");
  await section.scrollIntoViewIfNeeded();
  await shoot(page, "agents-claude-md");
});
