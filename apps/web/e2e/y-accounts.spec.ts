import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Task 26 on the hosted stack (JADE_HOSTED=1, its own database; see playwright.config.ts): sign up by email code
// (the dev outbox), onboarding, invite a teammate, the teammate accepts in a second browser, the owner makes and
// switches workspaces, then removes the teammate, whose open page loses access live. Fictional people only.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task26");
const SERVER_OWNER = { name: "Alex", email: "alex@example.com", password: "a long server passphrase" };
const SAM = "sam@example.com";
const LEE = "lee@example.com";

let origin: string;
let sam: Page;
let lee: Page;

/** Light and dark at 1440 and 390. Leaves the page at 1440, light. */
async function shoot(p: Page, name: string, o: { full?: boolean } = {}) {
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
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`), fullPage: o.full ?? false });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.evaluate(() => {
    localStorage.setItem("jade-theme", "light");
    document.documentElement.removeAttribute("data-theme");
  });
}

/** The newest message for `to` in the dev outbox. */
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
const codeIn = (text: string) => {
  const m = /(\d{3}) (\d{3})/.exec(text);
  if (!m) throw new Error("no code in the email");
  return `${m[1]}${m[2]}`;
};
const sidebar = (p: Page) => p.getByRole("complementary", { name: "Navigation" });

test.beforeAll(async ({ browser, baseURL, request }) => {
  origin = baseURL!;
  // A hosted server takes sign-ups once its owner has set it up.
  const setup = (await (await request.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await request.post("/api/v1/setup", { data: SERVER_OWNER, headers: { origin } })).status()).toBe(201);
  sam = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  lee = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
});

test.afterAll(async () => {
  await sam?.context().close();
  await lee?.context().close();
});

test("sign up by email code, then onboarding", async () => {
  // The hosted landing page: Start free and Sign in, no Request access.
  await sam.goto("/");
  const nav = sam.getByRole("banner");
  await expect(nav.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/signup");
  await expect(nav.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/signin");
  await expect(sam.getByRole("button", { name: "Request access" })).toHaveCount(0);
  fs.mkdirSync(SHOTS, { recursive: true });
  await sam.screenshot({ path: path.join(SHOTS, "landing-hosted-1440-light.png") });

  await nav.getByRole("link", { name: "Start free" }).click();
  await expect(sam).toHaveURL(/\/signup$/);
  await expect(sam.getByRole("heading", { name: "Create your Jade workspace" })).toBeVisible();
  await shoot(sam, "signup");
  await sam.getByLabel("Email").fill(SAM);
  await sam.getByRole("button", { name: "Email me a code" }).click();
  await expect(sam.getByText(`We sent a 6-digit code to ${SAM}`)).toBeVisible();
  await expect(sam.getByRole("button", { name: /Resend code in \d+ s/ })).toBeDisabled();
  await shoot(sam, "signup-code");

  // A wrong code says so and counts down the tries.
  const code = codeIn((await lastMail(sam.request, SAM, /sign-in code/)).text);
  const wrong = code === "000000" ? "111111" : "000000";
  await sam.getByLabel("Digit 1 of 6").fill(wrong);
  await expect(sam.getByRole("main").getByRole("alert")).toHaveText("That code isn't right. 4 tries left.");
  await sam.screenshot({ path: path.join(SHOTS, "signup-code-wrong-1440-light.png") });

  // Paste the right one into the first box: it fills all six and signs up.
  await sam.getByLabel("Digit 1 of 6").fill(code);
  await expect(sam).toHaveURL(/\/onboarding$/);
  await expect(sam.getByRole("heading", { name: "Welcome to Jade" })).toBeVisible();
  await expect(sam.getByLabel("Workspace name")).toHaveValue("sam's workspace");
  await sam.getByLabel("Workspace name").fill("Orbit team");
  await sam.getByLabel("First project").fill("Orbit");
  await expect(sam.getByLabel("Project key")).toHaveValue("ORB");
  await expect(sam.getByText("Its tasks are numbered ORB-1, ORB-2 and so on.")).toBeVisible();
  await shoot(sam, "onboarding");
  await sam.getByRole("button", { name: "Continue" }).click();
  await expect(sam).toHaveURL(/\/now$/);
  await expect(sidebar(sam).getByRole("button", { name: /Workspace: Orbit team/ })).toBeVisible();
  await expect(sidebar(sam).getByRole("link", { name: /^Orbit/ })).toBeVisible();
  // A fresh workspace: Now shows the designed empty state (the drawing, one line, one action), never a blank area.
  const empty = sam.getByTestId("now-empty");
  await expect(empty.getByText("No agents are working yet.")).toBeVisible();
  await expect(empty.getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "/settings/agents");
  await expect(empty.locator("img")).toHaveCount(1);
  // The Inbox too: the hand-off drawing and one line.
  await sidebar(sam).getByRole("link", { name: /^Inbox/ }).click();
  await expect(sam.getByTestId("inbox-empty").getByText("Nothing waiting on you.")).toBeVisible();
  // And Agents: the lease drawing and how to connect one.
  await sidebar(sam).getByRole("link", { name: /^Agents/ }).click();
  await expect(sam.getByTestId("agents-empty").getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "/settings/agents");
  // A first task, so the teammate has something to see.
  const projects = (await (await sam.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const orb = projects.projects.find((p) => p.key === "ORB")!;
  expect((await sam.request.post("/api/v1/tasks", { data: { projectId: orb.id, title: "Ship the onboarding checklist" }, headers: { origin } })).status()).toBe(201);
});

test("the owner invites a teammate from Settings → Members", async ({ playwright }) => {
  // Task 27: this server has billing set up (for y-billing), and Free is for one person. This spec is about invites,
  // so the server admin marks Sam's workspace exempt first (Settings → Admin's switch, through the API).
  const ws = (await (await sam.request.get("/api/v1/workspaces/current")).json()) as { id: string };
  const admin = await playwright.request.newContext({ baseURL: origin });
  expect((await admin.post("/api/v1/auth/login", { data: { email: SERVER_OWNER.email, password: SERVER_OWNER.password }, headers: { origin } })).status()).toBe(204);
  expect((await admin.patch(`/api/v1/admin/workspaces/${ws.id}`, { data: { exempt: true }, headers: { origin } })).status()).toBe(200);
  await admin.dispose();
  await sam.goto("/settings/members");
  const members = sam.getByRole("region", { name: "Members" }).or(sam.locator("#members"));
  await expect(sam.getByRole("table", { name: "Members" })).toContainText(SAM);
  await sam.getByLabel("Email to invite").fill(LEE);
  await sam.getByLabel("Role for the invite").selectOption("member");
  await sam.getByRole("button", { name: "Send invite" }).click();
  await expect(sam.getByRole("main").getByRole("status")).toHaveText(`Invite sent to ${LEE}.`);
  await expect(sam.getByRole("table", { name: "Pending invites" })).toContainText(LEE);
  await expect(members.first()).toBeVisible();
  await sam.locator("#members").scrollIntoViewIfNeeded();
  await shoot(sam, "settings-members", { full: true });
  const mail = await lastMail(sam.request, LEE, /invited to a workspace/);
  expect(mail.subject).toBe("You're invited to a workspace on Jade");
  expect(mail.text).toContain("Invited by: sam\nWorkspace: Orbit team\n");
});

test("the teammate accepts in a second browser with an email code", async () => {
  const mail = await lastMail(lee.request, LEE, /invited to a workspace/);
  const link = /\/invite\/[A-Za-z0-9_-]{43}/.exec(mail.text)![0];
  await lee.goto(link);
  await expect(lee.getByRole("heading", { name: "Join Orbit team" })).toBeVisible();
  await expect(lee.getByText("sam invited you to join as a member.")).toBeVisible();
  await expect(lee.locator("#email")).toHaveText(LEE);
  await shoot(lee, "invite");
  await lee.getByRole("button", { name: "Email me a code" }).click();
  await expect(lee.getByText(`We sent a 6-digit code to ${LEE}`)).toBeVisible();
  // Type it digit by digit: the focus moves along and the sixth digit sends it.
  const code = codeIn((await lastMail(lee.request, LEE, /sign-in code/)).text);
  await lee.getByLabel("Digit 1 of 6").click();
  await lee.keyboard.type(code, { delay: 30 });
  await expect(lee).toHaveURL(/\/now$/);
  await expect(sidebar(lee).getByText("Orbit team")).toBeVisible();
  await lee.goto("/p/ORB");
  await expect(lee.getByText("Ship the onboarding checklist")).toBeVisible();
  // The link is single use.
  await lee.goto(link);
  await expect(lee.getByRole("heading", { name: "This invite was already used" })).toBeVisible();
  await shoot(lee, "invite-used");

  // As a viewer (the owner changes Lee's role), Settings shows only Account, Appearance and Members, read-only.
  const members = (await (await sam.request.get("/api/v1/workspaces/current/members")).json()) as { members: { userId: string; email: string }[] };
  const leeId = members.members.find((m) => m.email === LEE)!.userId;
  const setRole = async (role: string) =>
    expect((await sam.request.patch(`/api/v1/workspaces/current/members/${leeId}`, { data: { role }, headers: { origin } })).status()).toBe(200);
  await setRole("viewer");
  await lee.goto("/settings/account");
  const nav = lee.getByRole("navigation", { name: "Settings" });
  await expect(nav.getByRole("link")).toHaveText(["Account", "Appearance", "Members"]);
  await lee.goto("/settings/members");
  await expect(lee.getByRole("table", { name: "Members" })).toContainText(SAM);
  await expect(lee.getByLabel("Email to invite")).toHaveCount(0);
  await expect(lee.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
  await lee.goto("/settings/webhooks");
  await expect(lee.getByTestId("settings-denied")).toContainText("Viewers can't change this.");
  await lee.goto("/settings/agents");
  await expect(lee.getByRole("button", { name: "New key" })).toHaveCount(0);
  await setRole("member");
  await lee.goto("/today");
});

test("the owner creates a second workspace and switches between them", async () => {
  await sam.goto("/today");
  await sidebar(sam).getByRole("button", { name: /Workspace: Orbit team/ }).click();
  const menu = sam.getByRole("menu", { name: "Workspaces" });
  await expect(menu.getByRole("menuitemradio", { name: /Orbit team/ })).toHaveAttribute("aria-checked", "true");
  await shoot(sam, "switcher");
  await sidebar(sam).getByRole("button", { name: /Workspace: Orbit team/ }).click();
  await sidebar(sam).getByRole("button", { name: /Workspace: Orbit team/ }).click();
  await menu.getByRole("menuitem", { name: "Create a workspace" }).click();
  await expect(sam).toHaveURL(/\/onboarding$/);
  await expect(sam.getByLabel("Workspace name")).toHaveValue("sam's workspace");
  await sam.getByRole("button", { name: "Skip for now" }).click();
  await expect(sam).toHaveURL(/\/now$/);
  await expect(sidebar(sam).getByRole("button", { name: /Workspace: sam's workspace/ })).toBeVisible();
  const me = (await (await sam.request.get("/api/v1/auth/me")).json()) as { workspaces: { name: string }[]; workspace: { name: string } };
  expect(me.workspaces).toHaveLength(2);
  await expect(sidebar(sam).getByRole("link", { name: /^Orbit/ })).toHaveCount(0);

  await sidebar(sam).getByRole("button", { name: /Workspace:/ }).click();
  await sam.getByRole("menu", { name: "Workspaces" }).getByRole("menuitemradio", { name: /Orbit team/ }).click();
  await expect(sidebar(sam).getByRole("button", { name: /Workspace: Orbit team/ })).toBeVisible();
  await expect(sidebar(sam).getByRole("link", { name: /^Orbit/ })).toBeVisible();
});

test("the owner removes the teammate, whose open page loses access live", async () => {
  await expect(sidebar(lee).getByText("Orbit team")).toBeVisible();
  await sam.goto("/settings/members");
  const row = sam.locator('tr[data-member="lee@example.com"]');
  await row.getByRole("button", { name: /Remove/ }).click();
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sam.getByRole("main").getByRole("status")).toHaveText(/was removed\./);
  // Lee's page closes its socket (4409), reloads and finds no workspace, within a few seconds.
  await expect(lee.getByRole("heading", { name: "You're not in any workspace" })).toBeVisible({ timeout: 10_000 });
  await expect(lee.getByRole("button", { name: "Create a workspace" })).toBeVisible();
  await shoot(lee, "no-workspace");
  // And the API agrees.
  expect((await lee.request.get("/api/v1/bootstrap")).status()).toBe(403);
});

test("sign in again by code, Settings → Account, and sign out everywhere", async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("/signin");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await shoot(page, "signin");
  await page.getByLabel("Email").fill(SAM);
  await page.getByRole("button", { name: "Email me a code" }).click();
  // Sam's sign-up code went out less than a minute ago: one code a minute per address. The page says how long.
  const wait = page.getByRole("main").getByRole("alert");
  await expect(page.getByText(/We sent a 6-digit code|Too many codes/)).toBeVisible();
  if (await wait.isVisible()) {
    const s = Number(/in (\d+) s/.exec((await wait.textContent()) ?? "")?.[1] ?? 60);
    await page.screenshot({ path: path.join(SHOTS, "signin-too-soon-1440-light.png") });
    await page.waitForTimeout((s + 1) * 1000);
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect(page.getByText(`We sent a 6-digit code to ${SAM}`)).toBeVisible();
  }
  await page.getByLabel("Digit 1 of 6").fill(codeIn((await lastMail(page.request, SAM, /sign-in code/)).text));
  await expect(page).toHaveURL(/\/now$/);
  await page.goto("/settings/account");
  const account = page.locator("#account");
  await expect(account).toContainText(SAM);
  await expect(account).toContainText("Email code");
  await account.scrollIntoViewIfNeeded();
  await shoot(page, "settings-account", { full: true });
  await account.getByRole("button", { name: "Sign out everywhere" }).click();
  await account.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(page).toHaveURL(/\/signin$/);
  // Sam's other browser is signed out too.
  await sam.reload();
  await expect(sam).toHaveURL(/\/signin$/, { timeout: 10_000 });
  await ctx.close();
});
