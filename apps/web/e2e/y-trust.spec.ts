import fs from "node:fs";
import path from "node:path";
import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";
import { bannedHits } from "../lib/site/banned";

// Task 28 on the self-hosted stack: the public trust pages (/security, /pricing, /status), the Trash view (a task, a
// project and a memory entry come back, each with a receipt) and an agent key's History. Self-contained and fictional:
// its own project (Hub, key HUB) and keys. Runs alone too: it does the first-run setup when the database is empty.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task28");
const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };

let page: Page;
let origin: string;
let req: APIRequestContext;

const post = async (url: string, data?: unknown) => {
  const r = await req.post(`/api/v1${url}`, { data: data ?? {}, headers: { origin } });
  expect(r.ok(), `POST ${url} → ${r.status()}`).toBe(true);
  return r.json();
};
const patch = async (url: string, data: unknown) => {
  const r = await req.patch(`/api/v1${url}`, { data, headers: { origin } });
  expect(r.ok(), `PATCH ${url} → ${r.status()}`).toBe(true);
  return r.json();
};
const del = async (url: string) => {
  const r = await req.delete(`/api/v1${url}`, { headers: { origin } });
  expect(r.ok(), `DELETE ${url} → ${r.status()}`).toBe(true);
};

/** A public page at 1440 and 390. The site is light only, so "dark" is the app set to dark: the page must stay light. */
async function shootPublic(p: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await p.setViewportSize({ width: w, height: h });
    for (const theme of ["light", "dark"] as const) {
      await p.evaluate((t) => localStorage.setItem("jade-theme", t), theme);
      await p.reload();
      await p.waitForTimeout(400);
      expect(await p.locator("html").getAttribute("data-theme"), `${name} stays light`).toBeNull();
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`), fullPage: true });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => localStorage.setItem("jade-theme", "light"));
}

/** An app screen's main panel at 1440 and 390, light and dark. */
async function shootApp(p: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const hideToasts = await p.addStyleTag({ content: "[data-testid=toast]{visibility:hidden !important}" });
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
      if (w < 600) await p.screenshot({ path: file });
      else await p.locator("main").screenshot({ path: file });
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
  req = ctx.request;
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: OWNER, headers: { origin } })).status()).toBe(201);
  else expect((await req.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin } })).status()).toBe(204);
  page = await ctx.newPage();
});
test.afterAll(async () => {
  await page?.context().close();
});

test("public pages: /security, /pricing and /status, signed out, with the site's footer", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();

  const sec = await p.goto("/security");
  expect(sec?.status()).toBe(200);
  await expect(p).toHaveTitle("Security · Jade");
  await expect(p.getByRole("heading", { level: 1 })).toHaveText("Security");
  for (const h of ["Keys are stored as fingerprints", "Risky changes wait for a person, and the server checks", "Workspace text is data, not instructions", "Outgoing requests can't reach private networks", "Workspaces are kept apart", "Secrets at rest", "Where your data lives", "Backups"])
    await expect(p.getByRole("heading", { level: 2, name: h })).toBeVisible();
  await expect(p.getByText("Jade holds no security certification")).toBeVisible();
  await expect(p.getByRole("link", { name: "security docs" })).toHaveAttribute("href", "/docs/security");
  expect(bannedHits(await sec!.text()), "security HTML").toEqual([]);
  // The footer: Pricing, Docs, Security, Changelog, Status, and the studio credit (no email anywhere).
  const foot = p.getByRole("navigation", { name: "Footer" });
  for (const [name, href] of [
    ["Pricing", "/pricing"],
    ["Docs", "/docs"],
    ["Security", "/security"],
    ["Changelog", "/docs/changelog"],
    ["Status", "/status"],
    ["Built by Yashvanth", "https://yup.fyi"],
  ] as const)
    await expect(foot.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  expect(await p.content()).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  // Self-hosted: the header offers Request access, not Start free.
  await expect(p.getByRole("banner").getByRole("link", { name: "Request access" })).toHaveAttribute("href", "/#request");
  await shootPublic(p, "security");

  // Pricing on a self-hosted server, which sells nothing: it says so, promises no prices, and answers only self-host questions.
  await p.goto("/pricing");
  await expect(p).toHaveTitle("Pricing · Jade");
  await expect(p.locator("header p").first()).toHaveText("This server runs Jade on its own, and a self-hosted Jade is free.");
  await expect(p.getByTestId("pricing-none")).toContainText("There is nothing to pay here: no plans and no limits.");
  for (const q of ["What does it cost?", "Where does my data live?", "How do I keep it up to date?"]) await expect(p.getByText(q, { exact: true })).toBeVisible();
  const pricingText = await p.locator("main").innerText();
  for (const hostedOnly of ["What counts as a seat?", "How do I pay?", "Pay when you outgrow it", "prices shown", "Razorpay"]) expect(pricingText).not.toContain(hostedOnly);
  await shootPublic(p, "pricing-selfhost");

  // Status: a live check of the API and its database, with the version.
  await p.goto("/status");
  await expect(p.getByRole("heading", { level: 1 })).toHaveText("Status");
  await expect(p.getByText("Jade is up")).toBeVisible();
  await expect(p.getByTestId("status-api")).toContainText(/^Up · \d+ ms$/);
  await expect(p.getByTestId("status-version")).toContainText("0.0.0");
  await shootPublic(p, "status-up");
  // The API stops answering: the page says so on the next check.
  await p.route("**/api/healthz", (r) => r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ db: "down" }) }));
  await p.getByRole("button", { name: "Check again" }).click();
  await expect(p.getByText("Jade's API is down")).toBeVisible();
  await expect(p.getByText("The API answered, but its database didn't.")).toBeVisible();
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, "status-down-1440-light.png"), fullPage: true });
  await ctx.close();
});

test("Trash: a deleted task, an archived project and an archived memory entry come back, each with a receipt", async () => {
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  let hub = projects.find((x) => x.key === "HUB");
  if (!hub) hub = (await post("/projects", { key: "HUB", name: "Hub", color: "#0f766e" })).results[0];
  const lab = (await post("/projects", { key: "LAB", name: "Lab notes", color: "#be185d" })).results[0] as { id: string };
  const task = (await post("/tasks", { projectId: hub!.id, title: "Rotate the staging certs" })).results[0] as { id: string; ref: string };
  await del(`/tasks/${task.id}`);
  const mem = await post("/projects/HUB/memory", { kind: "gotcha", text: "The staging certs expire every 90 days; the cron renews them." });
  await post(`/memory/${mem.entry.id}/archive`, { reason: "Automated now." });
  await post(`/projects/${lab.id}/archive`);

  await page.goto("/trash");
  await expect(page.getByRole("heading", { level: 1, name: "Trash" })).toBeVisible();
  const row = page.locator(`[data-testid=trash-task][data-ref="${task.ref}"]`);
  await expect(row).toContainText("Rotate the staging certs");
  await expect(row).toContainText("30 days left");
  await expect(row).toContainText("Deleted today");
  await expect(page.locator('[data-testid=trash-project][data-key="LAB"]')).toContainText("Lab notes");
  const memRow = page.getByTestId("trash-memory").filter({ hasText: "The staging certs expire every 90 days" });
  await expect(memRow).toContainText("Automated now.");
  // The sidebar links here.
  await expect(page.getByRole("navigation").or(page.getByRole("complementary", { name: "Navigation" })).getByRole("link", { name: "Trash" }).first()).toHaveAttribute("aria-current", "page");
  await shootApp(page, "trash");

  // The task: Restore, a receipt, and it is back in its project.
  await row.getByRole("button", { name: `Restore ${task.ref}` }).click();
  await expect(page.getByTestId("toast")).toContainText(`Restored ${task.ref}`);
  await expect(row).toHaveCount(0);
  const back = (await (await req.get(`/api/v1/tasks/${task.id}`)).json()) as { task: { deletedAt: string | null } };
  expect(back.task.deletedAt).toBeNull();
  // Undo on the receipt puts it back in the Trash.
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();

  // The project: Restore undoes its archive.
  await page.locator('[data-testid=trash-project][data-key="LAB"]').getByRole("button", { name: "Restore Lab notes" }).click();
  await expect(page.getByTestId("toast")).toContainText("Restored Lab notes");
  await expect(page.locator('[data-testid=trash-project][data-key="LAB"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Lab notes/ }).first()).toBeVisible();

  // The memory entry: Restore undoes its archive, so it is current again, as it was.
  await memRow.getByRole("button", { name: "Restore memory entry" }).click();
  await expect(page.getByTestId("toast")).toContainText("Memory entry restored");
  await expect(memRow).toHaveCount(0);
  const entries = (await (await req.get("/api/v1/projects/HUB/memory")).json()) as { entries: { id: string; status: string; statusReason: string | null }[] };
  expect(entries.entries.find((e) => e.id === mem.entry.id)).toMatchObject({ status: "active", statusReason: null });

  // A rule an agent proposed and a person rejected comes back to Needs review, never as an approved rule.
  const agent = await post("/agents", { name: "Claude · hub", projectIds: [hub!.id] });
  // A key with no cookie: a request with both is refused.
  const bare = await request.newContext({ baseURL: origin });
  const proposed = await bare.post("/api/v1/projects/HUB/memory", { data: { kind: "rule", text: "Rotate certs only from the deploy box." }, headers: { authorization: `Bearer ${agent.key}` } });
  expect(proposed.status()).toBe(201);
  const ruleId = ((await proposed.json()) as { entry: { id: string } }).entry.id;
  await bare.dispose();
  await post(`/memory/${ruleId}/archive`);
  const ruleRow = page.getByTestId("trash-memory").filter({ hasText: "Rotate certs only from the deploy box." });
  await expect(ruleRow).toBeVisible();
  await ruleRow.getByRole("button", { name: "Restore memory entry" }).click();
  await expect(ruleRow).toHaveCount(0);
  const all = (await (await req.get("/api/v1/projects/HUB/memory?status=all")).json()) as { entries: { id: string; status: string; confirmedAt: string | null }[] };
  expect(all.entries.find((e) => e.id === ruleId)).toMatchObject({ status: "needs_review", confirmedAt: null });
  await del(`/agents/${agent.agent.keyId}`);

  // Clean up for later specs: the project archived again, the task left in the Trash.
  await post(`/projects/${lab.id}/archive`);
});

test("an agent key's History: who changed its name, projects and access, and when", async () => {
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const hub = projects.find((x) => x.key === "HUB")!;
  const inbox = projects.find((x) => x.key === "INB")!;
  const made = await post("/agents", { name: "Claude · hub", projectIds: [hub.id] });
  const keyId = made.agent.keyId as string;
  await patch(`/agents/${keyId}`, { name: "Claude · hub-app" });
  await patch(`/agents/${keyId}`, { projectIds: [hub.id, inbox.id], scopes: ["tasks:read"] });

  await page.goto("/settings/agents");
  const btn = page.getByRole("button", { name: "History of Claude · hub-app" });
  await btn.click();
  await expect(btn).toHaveAttribute("aria-expanded", "true");
  const hist = page.getByRole("region", { name: "History of Claude · hub-app" });
  const edits = hist.getByTestId("key-edit");
  await expect(edits).toHaveCount(2);
  await expect(edits.nth(0)).toContainText("Added INB");
  await expect(edits.nth(0)).toContainText("Access: read and write → read only");
  await expect(edits.nth(0)).toContainText("You ·");
  await expect(edits.nth(1)).toContainText("Renamed from “Claude · hub” to “Claude · hub-app”");
  await expect(hist).toContainText("Created");
  await hist.scrollIntoViewIfNeeded();
  await shootApp(page, "key-history");
  // Never the key itself.
  expect(await hist.innerText()).not.toContain(made.key);
  await del(`/agents/${keyId}`);
});
