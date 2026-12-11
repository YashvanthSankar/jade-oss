import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { dbUrl, E2E } from "./ports";

// Task 27 on the hosted stack with a fake Razorpay (e2e/fake-razorpay.mjs; Razorpay's checkout.js is stubbed so the
// "customer" pays at once). The flow: Free → the project limit → upgrade to Team → active by webhook → invite → seats
// 2 → 3 → cancel → the period ends → Free over its limits (the owner works, the teammate is read-only) →
// resubscribe → a failed payment's banner; and the landing's pricing. Fictional people only.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task27");
const SERVER_OWNER = { name: "Alex", email: "alex@example.com", password: "a long server passphrase" };
const FAKE = `http://localhost:${E2E.fakeRazorpay}`;
const NINA = "nina@example.com";
const OMAR = "omar@example.com";
const PIA = "pia@example.com";
// The hosted stack's database (scripts/dev-pg.sh): the spec moves a paid month into the past, as real time would.
const DB_URL = dbUrl(E2E.hostedDb);

let origin: string;
let nina: Page;
let omar: Page;

/** Razorpay's checkout.js, stubbed: open() has the fake Razorpay charge the subscription and hand back a signed response. */
const FAKE_CHECKOUT_JS = `window.Razorpay = class {
  constructor(o) { this.o = o; }
  open() {
    fetch("${FAKE}/_test/pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription_id: this.o.subscription_id }) })
      .then((r) => r.json())
      .then((resp) => this.o.handler(resp));
  }
};`;
async function stubCheckout(ctx: BrowserContext) {
  await ctx.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_CHECKOUT_JS }));
}

/** Light and dark at 1440 and 390. Leaves the page at 1440, light. */
async function shoot(p: Page, name: string, o: { full?: boolean; locator?: string } = {}) {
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
      const file = path.join(SHOTS, `${name}-${w}-${theme}.png`);
      if (o.locator) await p.locator(o.locator).screenshot({ path: file });
      else await p.screenshot({ path: file, fullPage: o.full ?? false });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
  });
}

/** The newest sign-in code or invite in the dev outbox for `to`. */
async function lastMail(req: APIRequestContext, to: string, match: RegExp) {
  let found: { subject: string; text: string } | undefined;
  await expect
    .poll(async () => {
      const r = await req.get(`/api/v1/dev/outbox?to=${encodeURIComponent(to)}`);
      const { messages } = (await r.json()) as { messages: { subject: string; text: string }[] };
      found = [...messages].reverse().find((m) => match.test(m.subject));
      return !!found;
    })
    .toBe(true);
  return found!;
}
/** Signs in (or up) by email code through the API in this browser's cookie jar; with an invite token, joins too. */
async function codeSignIn(req: APIRequestContext, email: string, invite?: string) {
  expect((await req.post("/api/v1/auth/email/start", { data: { email, ...(invite ? { invite } : {}) }, headers: { origin } })).status()).toBe(204);
  const mail = await lastMail(req, email, /sign-in code/);
  const m = /(\d{3}) (\d{3})/.exec(mail.text)!;
  const r = await req.post("/api/v1/auth/email/verify", { data: { email, code: `${m[1]}${m[2]}`, ...(invite ? { invite } : {}) }, headers: { origin } });
  expect(r.status()).toBe(200);
}
const quantity = async (req: APIRequestContext) => {
  const { items } = (await (await req.get(`${FAKE}/_test/subscriptions`)).json()) as { items: { status: string; quantity: number }[] };
  return items.filter((s) => s.status === "active").at(-1)?.quantity ?? null;
};
const planLine = (p: Page) => p.getByTestId("plan-line");

test.beforeAll(async ({ browser, baseURL, request }) => {
  origin = baseURL!;
  const setup = (await (await request.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await request.post("/api/v1/setup", { data: SERVER_OWNER, headers: { origin } })).status()).toBe(201);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await stubCheckout(ctx);
  nina = await ctx.newPage();
  omar = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
});
test.afterAll(async () => {
  await nina?.context().close();
  await omar?.context().close();
});

test("Free: the landing shows the plans; a new workspace is on Free and hits the project limit with plain words", async () => {
  // The landing's pricing: Free, Pro and Team at the fake Razorpay plans' prices, and the founder places left.
  await nina.goto("/");
  const pricing = nina.getByTestId("pricing");
  await expect(pricing).toBeVisible();
  await expect(pricing).toContainText("₹0");
  await expect(pricing).toContainText("₹999");
  await expect(pricing).toContainText("₹799");
  await expect(nina.getByTestId("founder-landing")).toContainText("Pro ₹499 per month, Team ₹499 a seat per month");
  await expect(nina.getByTestId("founder-landing")).toContainText("10 of 10 left");
  await pricing.scrollIntoViewIfNeeded();
  await shoot(nina, "landing-pricing", { locator: "#pricing .frame" });

  // /pricing (Task 28): the same plans and prices in the docs' look, Start free on the hosted service, and the questions.
  await nina.goto("/pricing");
  const plans = nina.getByTestId("pricing-plans");
  await expect(plans).toContainText("₹0");
  await expect(plans).toContainText("₹999");
  await expect(plans).toContainText("₹799");
  await expect(nina.getByTestId("founder-pricing")).toContainText("10 of 10 left");
  await expect(plans.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/signup");
  await expect(nina.getByRole("banner").getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/signup");
  await expect(nina.getByText("What counts as a seat?", { exact: true })).toBeVisible();
  const TASK28 = path.resolve(SHOTS, "../task28");
  fs.mkdirSync(TASK28, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await nina.setViewportSize({ width: w, height: h });
    await nina.waitForTimeout(300);
    await nina.screenshot({ path: path.join(TASK28, `pricing-hosted-${w}-light.png`), fullPage: true });
  }
  // Task 29: the hosted home page (Start free, live prices) and /pricing, in the new look.
  const TASK29 = path.resolve(SHOTS, "../task29");
  fs.mkdirSync(TASK29, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await nina.setViewportSize({ width: w, height: h });
    for (const [url, name] of [
      ["/", "home-hosted"],
      ["/pricing", "pricing-hosted"],
    ] as const) {
      await nina.goto(url);
      await expect(nina.getByTestId(url === "/" ? "founder-landing" : "founder-pricing")).toBeVisible();
      await nina.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 400) {
          scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 40));
        }
        scrollTo(0, 0);
      });
      await nina.waitForTimeout(1100);
      await nina.screenshot({ path: path.join(TASK29, `${name}-${w}.png`), fullPage: true });
    }
  }
  await nina.setViewportSize({ width: 1440, height: 900 });

  await codeSignIn(nina.request, NINA);
  await nina.goto("/settings/billing");
  await expect(planLine(nina)).toHaveText("Free · 1 person · 3 projects · 2 agent keys");
  await expect(nina.getByTestId("free-usage")).toContainText("0 of 3 active projects");
  await expect(nina.getByRole("button", { name: "Choose Team" })).toBeVisible();
  await expect(nina.getByTestId("founder-note")).toHaveText("Founder price for life: Pro ₹499/month, Team ₹499 a seat/month. 10 of 10 left.");
  await shoot(nina, "billing-free", { full: true });

  // Orbit, Lumen and Home are Free's 3 (the built-in Inbox doesn't count); the 4th is refused in plain words, with Upgrade.
  for (const [key, name] of [
    ["ORB", "Orbit"],
    ["LUM", "Lumen"],
    ["HOM", "Home"],
  ]) expect((await nina.request.post("/api/v1/projects", { data: { key, name }, headers: { origin } })).status()).toBe(201);
  await nina.goto("/today");
  await nina.locator("body").click({ position: { x: 5, y: 5 } });
  await nina.keyboard.press("ControlOrMeta+k");
  await nina.keyboard.type("new project");
  await nina.keyboard.press("Enter");
  const dlg = nina.getByRole("dialog", { name: "New project" });
  await dlg.getByLabel("Name").fill("Studio");
  await dlg.getByRole("button", { name: "Create project" }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Free includes 3 projects. Archive one or upgrade to Pro. Upgrade");
  await shoot(nina, "free-limit");
  await dlg.getByRole("link", { name: "Upgrade" }).click();
  await expect(nina).toHaveURL(/\/settings\/billing$/);
});

test("upgrade to Team: Razorpay Checkout, verified, active by webhook; the 4th project works", async () => {
  await nina.getByRole("button", { name: "Choose Team" }).click();
  await expect(nina.getByRole("status").filter({ hasText: "Payment received. You're on Team." })).toBeVisible();
  await expect(planLine(nina)).toContainText("Team · 2 seats · ₹998/month · renews");
  await expect(nina.getByText("Founder price, for life.")).toBeVisible();
  await expect(nina.getByRole("table", { name: "Invoices" })).toContainText("₹998");
  await shoot(nina, "billing-team", { full: true });
  expect(await quantity(nina.request)).toBe(2);
  expect((await nina.request.post("/api/v1/projects", { data: { key: "STU", name: "Studio" }, headers: { origin } })).status()).toBe(201);
});

test("invite: seats follow the team, 2 → 3", async ({ playwright }) => {
  for (const email of [OMAR, PIA]) {
    expect((await nina.request.post("/api/v1/workspaces/current/invites", { data: { email, role: "member" }, headers: { origin } })).status()).toBe(201);
    const mail = await lastMail(nina.request, email, /invited to a workspace/);
    const token = /\/invite\/([A-Za-z0-9_-]{43})/.exec(mail.text)![1]!;
    const req = email === OMAR ? omar.request : await playwright.request.newContext({ baseURL: origin });
    await codeSignIn(req, email, token);
    if (email === OMAR) expect(await quantity(nina.request)).toBe(2);
  }
  await expect.poll(() => quantity(nina.request)).toBe(3);
  await nina.goto("/settings/billing");
  await expect(planLine(nina)).toContainText("Team · 3 seats · ₹1,497/month");
});

test("cancel; the paid month ends; Free over its limits: the owner works, the teammate is read-only; nothing is deleted", async () => {
  await nina.getByRole("button", { name: "Cancel plan" }).click();
  await nina.getByRole("button", { name: "Cancel plan" }).click();
  await expect(planLine(nina)).toContainText("· ends ");
  await shoot(nina, "billing-cancelled", { full: true });

  // The paid month runs out (moved into the past here; real time would take a month), then Razorpay ends the plan.
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  await sql`update workspace_billing set paid_through = now() - interval '1 minute', current_period_end = now() - interval '1 minute' where cancel_at_period_end and state = 'active'`;
  await sql.end();
  expect((await nina.request.post(`${FAKE}/_test/end-cycle`, { data: {} })).status()).toBe(200);
  await expect.poll(async () => ((await (await nina.request.get("/api/v1/billing")).json()) as { state: string }).state).toBe("free");
  await nina.goto("/settings/billing");
  await expect(planLine(nina)).toHaveText("Free · 1 person · 3 projects · 2 agent keys");
  await expect(nina.getByTestId("free-usage")).toContainText("4 of 3 active projects");
  await expect(nina.getByTestId("free-usage")).toContainText("3 people (Free has 1)");
  await expect(nina.getByText("The paid plan ended on")).toBeVisible();
  await shoot(nina, "billing-free-over", { full: true });

  // The owner: a quiet banner; edits work; a 5th project doesn't.
  await nina.goto("/today");
  await expect(nina.getByTestId("billing-banner")).toContainText("Free has one writer: you. Upgrade to let everyone edit.");
  await shoot(nina, "banner-owner-over");
  const projects = (await (await nina.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const orb = projects.projects.find((p) => p.key === "ORB")!;
  expect((await nina.request.post("/api/v1/tasks", { data: { projectId: orb.id, title: "Ship the onboarding checklist" }, headers: { origin } })).status()).toBe(201);
  const fifth = await nina.request.post("/api/v1/projects", { data: { key: "PDQ", name: "More" }, headers: { origin } });
  expect(fifth.status()).toBe(402);
  expect(((await fifth.json()) as { message: string }).message).toBe("Free includes 3 projects. Archive one or upgrade to Pro.");

  // The teammate: reads work, writes don't, and the page says so.
  // Quick-add lives on My tasks (Now has none since the redesign).
  await omar.goto("/tasks");
  await expect(omar.getByTestId("billing-banner")).toHaveText("Read-only: Free has one writer, nina.");
  await omar.getByLabel("Add a task").fill("ORB Fix dark mode contrast");
  await omar.keyboard.press("Enter");
  await expect(omar.getByRole("status").filter({ hasText: "Read-only: this workspace is on Free, where only one person can make changes." }).first()).toBeVisible();
  await shoot(omar, "banner-member-readonly");
  expect((await omar.request.post("/api/v1/tasks", { data: { projectId: orb.id, title: "No" }, headers: { origin } })).status()).toBe(402);
  expect((await omar.request.get("/api/v1/tasks")).status()).toBe(200);
  const members = (await (await nina.request.get("/api/v1/workspaces/current/members")).json()) as { members: unknown[] };
  expect(members.members).toHaveLength(3);
});

test("resubscribe: Team again, the teammate can write; then a failed payment shows the owner's banner", async () => {
  await nina.goto("/settings/billing");
  await nina.getByRole("button", { name: "Choose Team" }).click();
  await expect(nina.getByRole("status").filter({ hasText: "Payment received. You're on Team." })).toBeVisible();
  await expect(planLine(nina)).toContainText("Team · 3 seats · ₹1,497/month");
  const projects = (await (await omar.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const orb = projects.projects.find((p) => p.key === "ORB")!;
  expect((await omar.request.post("/api/v1/tasks", { data: { projectId: orb.id, title: "Write the changelog" }, headers: { origin } })).status()).toBe(201);

  expect((await nina.request.post(`${FAKE}/_test/fail-charge`, { data: {} })).status()).toBe(200);
  await expect.poll(async () => ((await (await nina.request.get("/api/v1/billing")).json()) as { state: string }).state).toBe("past_due");
  await nina.goto("/settings/billing");
  await expect(planLine(nina)).toContainText("Payment failed: pay by");
  await shoot(nina, "billing-past-due", { full: true });
  await nina.goto("/today");
  await expect(nina.getByTestId("billing-banner")).toContainText("Payment failed. Pay by");
  await expect(nina.getByTestId("billing-banner").getByRole("link", { name: "Pay now" })).toBeVisible();
  await shoot(nina, "banner-owner-past-due");
  // Teammates don't see a payment banner.
  await omar.goto("/today");
  await expect(omar.getByTestId("billing-banner")).toHaveCount(0);
});

test("the server admin's list and exempt switch", async ({ playwright }) => {
  const admin = await playwright.request.newContext({ baseURL: origin });
  expect((await admin.post("/api/v1/auth/login", { data: { email: SERVER_OWNER.email, password: SERVER_OWNER.password }, headers: { origin } })).status()).toBe(204);
  const page = await (await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, storageState: await admin.storageState() })).newPage();
  await page.goto("/settings/admin");
  const table = page.getByRole("table", { name: "Workspaces" });
  await expect(table).toContainText(NINA);
  await shoot(page, "admin", { full: true });
  await page.goto("/settings/account");
  await expect(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Admin" })).toBeVisible();
  await page.context().close();
  await admin.dispose();
});

test("the server admin's ₹10 test payment: only the admin sees it, it completes with the fake and gives Pro", async ({ playwright }) => {
  // A non-admin owner (a fresh Free workspace, Upgrade showing) never sees the test line.
  const quinn = await (await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await codeSignIn(quinn.request, "quinn@example.com");
  await quinn.goto("/settings/billing");
  await expect(quinn.getByRole("button", { name: "Choose Pro" })).toBeVisible();
  await expect(quinn.getByTestId("test-checkout")).toHaveCount(0);
  await expect(quinn.getByRole("button", { name: "Pay ₹10" })).toHaveCount(0);
  await quinn.context().close();

  // The admin, in their own workspace (exempt: it never pays), sees the test line all the same.
  const admin = await playwright.request.newContext({ baseURL: origin });
  expect((await admin.post("/api/v1/auth/login", { data: { email: SERVER_OWNER.email, password: SERVER_OWNER.password }, headers: { origin } })).status()).toBe(204);
  const ctx = await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, storageState: await admin.storageState() });
  await stubCheckout(ctx);
  const page = await ctx.newPage();
  await page.goto("/settings/billing");
  await expect(planLine(page)).toHaveText("Exempt: no plan needed on this server");
  await expect(page.getByRole("button", { name: "Choose Pro" })).toHaveCount(0);
  await expect(page.getByTestId("test-checkout")).toContainText("Test payment: ₹10 (only you see this)");
  await shoot(page, "test-payment", { full: true });
  const founderLeft = async () => ((await (await page.request.get("/api/v1/billing")).json()) as { founder: { left: number } }).founder.left;
  const leftBefore = await founderLeft();
  await page.getByRole("button", { name: "Pay ₹10" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment received. You're on Pro." })).toBeVisible();
  await expect(planLine(page)).toContainText("Pro · ₹10 test · renews");
  await expect(page.getByTestId("test-checkout")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Switch to Team" })).toHaveCount(0);
  const { items } = (await (await page.request.get(`${FAKE}/_test/subscriptions`)).json()) as { items: { plan_id: string; status: string; quantity: number }[] };
  expect(items.filter((s) => s.plan_id === "plan_e2etest")).toEqual([expect.objectContaining({ status: "active", quantity: 1 })]);
  // It never takes a founder place.
  expect(await founderLeft()).toBe(leftBefore);
  await shoot(page, "test-payment-pro", { full: true });

  // Cancel test: it ends now and the workspace is exempt again.
  await page.getByRole("button", { name: "Cancel test" }).click();
  await page.getByRole("button", { name: "Cancel test" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Test cancelled. The workspace is exempt again." })).toBeVisible();
  await expect(planLine(page)).toHaveText("Exempt: no plan needed on this server");
  await expect(page.getByTestId("test-checkout")).toBeVisible();
  await ctx.close();
  await admin.dispose();
});

test("discount codes: the admin makes one; an owner redeems it (₹10 for the first month, then ₹999/month); past its uses it is used up", async ({ playwright }) => {
  // The server admin makes a code with one use in Settings → Admin.
  const admin = await playwright.request.newContext({ baseURL: origin });
  expect((await admin.post("/api/v1/auth/login", { data: { email: SERVER_OWNER.email, password: SERVER_OWNER.password }, headers: { origin } })).status()).toBe(204);
  const adminPage = await (await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, storageState: await admin.storageState() })).newPage();
  await adminPage.goto("/settings/admin");
  const codes = adminPage.getByTestId("admin-codes");
  await codes.getByLabel("Code", { exact: true }).fill("friends-e2e");
  await codes.getByLabel("Max uses").fill("1");
  await codes.getByRole("button", { name: "Create code" }).click();
  const row = codes.locator('tr[data-code="FRIENDS-E2E"]');
  await expect(row).toContainText("0 of 1");
  await expect(row).toContainText("On");

  // An owner on Free enters it under Pro and sees the offer, then pays.
  const ctx = await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } });
  await stubCheckout(ctx);
  const rhea = await ctx.newPage();
  await codeSignIn(rhea.request, "rhea@example.com");
  await rhea.goto("/settings/billing");
  await rhea.getByRole("button", { name: "Have a code?" }).click();
  await rhea.getByLabel("Discount code").fill("friends-e2e");
  await rhea.getByRole("button", { name: "Apply" }).click();
  await expect(rhea.getByTestId("code-offer")).toHaveText("Code FRIENDS-E2E: ₹10 for the first month, then ₹999/month. Cancel any time. Remove");
  const founderLeft = async () => ((await (await rhea.request.get("/api/v1/billing")).json()) as { founder: { left: number } }).founder.left;
  const leftBefore = await founderLeft();
  expect(leftBefore).toBeGreaterThan(0);
  await shoot(rhea, "code-offer", { full: true });
  await rhea.getByRole("button", { name: "Choose Pro" }).click();
  await expect(rhea.getByRole("status").filter({ hasText: "Payment received. You're on Pro." })).toBeVisible();
  // Pro for the ₹10 month, then normal Pro from its first charge 30 days on (cancel before then: nothing more).
  const from = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  await expect(planLine(rhea)).toHaveText(`Pro · ₹10 first month · then ₹999/month from ${from}`);
  await expect(rhea.getByTestId("first-month")).toHaveText(`Cancel before ${from} to pay nothing more.`);
  await expect(rhea.getByRole("button", { name: "Cancel plan" })).toBeVisible();
  // A code never takes a founder place, even while places are free.
  expect(await founderLeft()).toBe(leftBefore);
  await expect(rhea.getByRole("button", { name: "Switch to Team" })).toHaveCount(0);
  await shoot(rhea, "code-pro", { full: true });
  // Normal Pro (never founder), starting in 30 days, with the ₹10 add-on paid at authorisation.
  const { items } = (await (await rhea.request.get(`${FAKE}/_test/subscriptions`)).json()) as { items: { plan_id: string; status: string; notes: unknown; total_count: number; start_at: number; paid_count: number; addons: unknown }[] };
  const mine = items.filter((s) => (s.notes as { code?: string }).code === "FRIENDS-E2E");
  expect(mine).toEqual([expect.objectContaining({ plan_id: "plan_e2epro", status: "authenticated", total_count: 120, paid_count: 0, addons: [{ item: { name: "Jade Pro: first month (code FRIENDS-E2E)", amount: 1000, currency: "INR" } }] })]);
  expect(Math.abs(mine[0]!.start_at - (Date.now() / 1000 + 30 * 86_400))).toBeLessThan(600);
  await ctx.close();

  // Another owner: the code is used up.
  const sol = await (await nina.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await codeSignIn(sol.request, "sol@example.com");
  await sol.goto("/settings/billing");
  await sol.getByRole("button", { name: "Have a code?" }).click();
  await sol.getByLabel("Discount code").fill("FRIENDS-E2E");
  await sol.getByRole("button", { name: "Apply" }).click();
  await expect(sol.getByTestId("code-error")).toHaveText("That code has been used up.");
  const r = await sol.request.post("/api/v1/billing/checkout", { data: { plan: "pro", code: "FRIENDS-E2E" }, headers: { origin } });
  expect(r.status()).toBe(409);
  expect(await r.json()).toMatchObject({ code: "discount_code", reason: "used_up" });
  await sol.context().close();

  await adminPage.reload();
  await expect(adminPage.getByTestId("admin-codes").locator('tr[data-code="FRIENDS-E2E"]')).toContainText("1 of 1");
  await expect(adminPage.getByTestId("admin-codes").locator('tr[data-code="FRIENDS-E2E"]')).toContainText("Used up");
  await shoot(adminPage, "admin-codes", { full: true });
  await adminPage.context().close();
  await admin.dispose();
});
