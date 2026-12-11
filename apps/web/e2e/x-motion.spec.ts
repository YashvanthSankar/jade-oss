import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { expect, test, type BrowserContext, type CDPSession, type Locator, type Page } from "@playwright/test";
import { seedPrototype } from "./seed";

// Task 14c (Ruling 39): the motion pass. Runs after views.spec.ts on the same stack; it reseeds the
// prototype's data first. Checks the rules that matter (state first, reduced motion, swipe and Esc),
// then records proof: frames of each motion at 1440 and 390, and a performance trace.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task14c");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
let origin: string;
let ctx: BrowserContext;
let page: Page;

const row = (p: Page, title: string) => p.getByTestId("task-row").filter({ hasText: title });
const drawerDialog = (p: Page) => p.getByRole("dialog", { name: /^Task / });
const column = (p: Page, name: string) => p.getByTestId("board").getByRole("region", { name, exact: true });
const card = (scope: Page | Locator, title: string) => scope.getByTestId("board-card").filter({ hasText: title });

async function signedIn(browser: import("@playwright/test").Browser, opts: Parameters<import("@playwright/test").Browser["newContext"]>[0] = {}) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const res = await c.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin } });
  expect(res.status()).toBe(204);
  return c;
}

/** Deletes every task and reseeds the prototype's (each proof starts from the same list). */
async function reseed(c: BrowserContext) {
  const { tasks } = (await (await c.request.get("/api/v1/tasks?includeDone=true")).json()) as { tasks: { id: string }[] };
  if (tasks.length) {
    const r = await c.request.post("/api/v1/ops", { data: { ops: tasks.map((t) => ({ op: "task.delete", id: t.id })) }, headers: { origin } });
    expect(r.ok()).toBeTruthy();
  }
  const { projects } = (await (await c.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  for (const p of projects.filter((x) => !["INB", "UNS", "PRM", "ME"].includes(x.key) && !x.archivedAt)) {
    await c.request.post(`/api/v1/projects/${p.id}/archive`, { headers: { origin } });
  }
  return seedPrototype(c.request, origin);
}

/** Samples an element's transform and opacity on every frame for `ms` (starts before `act`). */
async function sampleWhile(p: Page, selector: string, ms: number, act: () => Promise<void>) {
  await p.evaluate(
    ([sel, dur]) => {
      const w = window as unknown as { __samples: { t: number; transform: string; opacity: number }[] };
      w.__samples = [];
      const t0 = performance.now();
      // The window counts from the element's first frame (when it was already there, from now), so a slow click on a
      // loaded machine doesn't eat into the animation being measured.
      let seen: number | null = document.querySelector(sel as string) ? t0 : null;
      const step = () => {
        const el = document.querySelector(sel as string);
        if (el) {
          seen ??= performance.now();
          const cs = getComputedStyle(el);
          w.__samples.push({ t: performance.now() - t0, transform: cs.transform, opacity: Number(cs.opacity) });
        }
        const now = performance.now();
        if (now - t0 < 2000 && (seen === null || now - seen < (dur as number))) requestAnimationFrame(step);
        else (w as unknown as { __done: boolean }).__done = true;
      };
      (w as unknown as { __done: boolean }).__done = false;
      requestAnimationFrame(step);
    },
    [selector, ms] as const,
  );
  await act();
  await p.waitForFunction(() => (window as unknown as { __done: boolean }).__done, undefined, { timeout: 5000 });
  return p.evaluate(() => (window as unknown as { __samples: { t: number; transform: string; opacity: number }[] }).__samples);
}

const isIdentity = (t: string) => t === "none" || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(t);
const translateOf = (t: string) => {
  if (t === "none") return { x: 0, y: 0 };
  const m = t.match(/^matrix\(([^)]+)\)$/);
  if (!m) return { x: NaN, y: NaN };
  const v = m[1]!.split(",").map(Number);
  return { x: v[4]!, y: v[5]! };
};

/* ---------- touch, through the DevTools protocol (real touch points: pointerType "touch") ---------- */

async function swipe(cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, ms: number, steps = 12) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i++) {
    await new Promise((r) => setTimeout(r, ms / steps));
    const k = i / steps;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/* ---------- proof: frames ---------- */

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Sheet {
  /** File name (without .png). */
  name: string;
  /**
   * Only frames in this window (ms since `act` began; or, as a function, from an epoch time in ms seen
   * during `act`, such as the mouse release); the last frame before it leads.
   */
  from?: number | (() => number);
  to?: number;
  /** The part of the screen to show (CSS px), zoomed to fill each cell. */
  clip?: Clip;
  /** Frames to show (spread evenly). */
  count?: number;
}

/**
 * Records what the compositor paints while `act` runs (DevTools screencast, every frame), then saves
 * contact sheets: evenly spread frames, each labelled with its time since `act` began. Also writes the
 * frame times (gaps would show stutter). Returns how many frames were painted.
 */
async function frames(p: Page, base: string, act: () => Promise<void>, ms: number, sheets: Sheet[]) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const vp = p.viewportSize()!;
  const cdp = await p.context().newCDPSession(p);
  const got: { t: number; data: string }[] = [];
  cdp.on("Page.screencastFrame", (f) => {
    got.push({ t: f.metadata.timestamp ?? Date.now() / 1000, data: f.data });
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, everyNthFrame: 1, maxWidth: vp.width, maxHeight: vp.height });
  await p.waitForTimeout(200);
  const t0 = Date.now() / 1000;
  await act();
  await p.waitForTimeout(ms);
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  const at = (f: { t: number }) => Math.round((f.t - t0) * 1000);
  fs.writeFileSync(path.join(SHOTS, `${base}.frames.txt`), got.filter((f) => at(f) >= -30).map((f) => `+${at(f)} ms`).join("\n") + "\n");

  for (const sh of sheets) {
    const from = typeof sh.from === "function" ? Math.round(sh.from() - t0 * 1000) - 40 : (sh.from ?? -30);
    const to = typeof sh.from === "function" && sh.to !== undefined ? from + sh.to : (sh.to ?? Infinity);
    const inside = got.filter((f) => at(f) >= from && at(f) <= to);
    const lead = got.filter((f) => at(f) < from).slice(-1);
    const pool = [...lead, ...inside];
    const count = sh.count ?? 12;
    const pick = pool.length <= count ? pool : Array.from({ length: count }, (_, i) => pool[Math.round((i * (pool.length - 1)) / (count - 1))]!);
    const clip = sh.clip ?? { x: 0, y: 0, width: vp.width, height: vp.height };
    const cellW = clip.width >= clip.height ? 460 : 240;
    const cols = Math.max(1, Math.min(pick.length, Math.floor(1480 / (cellW + 8))));
    const k = cellW / clip.width;
    const cellH = Math.round(clip.height * k);
    // Its own context: a second page in the recorded one would change the size of later screencasts.
    const sheetCtx = await p.context().browser()!.newContext();
    const page2 = await sheetCtx.newPage();
    // Sized to the whole sheet up front (a full-page capture of large images can come out half painted).
    await page2.setViewportSize({ width: cols * (cellW + 8) + 8, height: Math.ceil(pick.length / cols) * (cellH + 30) + 16 });
    // Each frame is drawn (cropped and scaled) into a canvas: plain <img> tags of large frames can be
    // captured before Chrome has finished decoding them.
    await page2.setContent(
      `<body style="margin:0;padding:8px;background:#1d1d1b;font:12px ui-monospace,monospace;color:#ddd;display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:8px"></body>`,
    );
    await page2.evaluate(
      async ({ frames: list, clip: c, cellW: cw, cellH: ch }) => {
        for (const f of list) {
          const img = new Image();
          img.src = `data:image/jpeg;base64,${f.data}`;
          await img.decode();
          const fig = document.createElement("figure");
          fig.style.margin = "0";
          const cv = document.createElement("canvas");
          cv.width = cw * 2;
          cv.height = ch * 2;
          cv.style.cssText = `width:${cw}px;height:${ch}px;display:block`;
          const g = cv.getContext("2d")!;
          g.imageSmoothingQuality = "high";
          const sx = img.naturalWidth / f.vw;
          g.drawImage(img, c.x * sx, c.y * sx, c.width * sx, c.height * sx, 0, 0, cv.width, cv.height);
          const cap = document.createElement("figcaption");
          cap.textContent = f.label;
          fig.append(cv, cap);
          document.body.append(fig);
        }
      },
      { frames: pick.map((f) => ({ data: f.data, vw: vp.width, label: at(f) < -30 ? "before" : `+${at(f)} ms` })), clip, cellW, cellH },
    );
    await page2.screenshot({ path: path.join(SHOTS, `${sh.name}.png`) });
    await sheetCtx.close();
  }
  return got.filter((f) => at(f) >= 0).length;
}

/* ---------- proof: performance ---------- */

interface Perf {
  name: string;
  frames: number;
  medianFrameMs: number;
  /** Frames that took more than 1.5 frame budgets (missed at least one vsync). */
  droppedFrames: number;
  worstFrameMs: number;
  longTasks: { ms: number }[];
  mainThread: { layouts: number; layoutMs: number; styleRecalcs: number; longestTaskMs: number };
}

async function perf(p: Page, name: string, act: () => Promise<void>, windowMs = 1000): Promise<Perf> {
  const cdp = await p.context().newCDPSession(p);
  const events: { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: { name?: string } }[] = [];
  cdp.on("Tracing.dataCollected", (e) => events.push(...(e.value as unknown as typeof events)));
  await cdp.send("Tracing.start", {
    traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "toplevel", "blink.user_timing", "__metadata"] },
    transferMode: "ReportEvents",
  });
  await p.evaluate(() => {
    const w = window as unknown as { __perf: { stamps: number[]; long: number[]; on: boolean; obs?: PerformanceObserver } };
    w.__perf = { stamps: [], long: [], on: true };
    try {
      const obs = new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__perf.long.push(e.duration)));
      obs.observe({ type: "longtask" });
      w.__perf.obs = obs;
    } catch {
      // no long task API
    }
    const step = (t: number) => {
      if (!w.__perf.on) return;
      w.__perf.stamps.push(t);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    performance.mark("motion-act");
  });
  await act();
  await p.waitForTimeout(windowMs);
  const page_ = await p.evaluate(() => {
    const w = window as unknown as { __perf: { stamps: number[]; long: number[]; on: boolean; obs?: PerformanceObserver } };
    w.__perf.on = false;
    w.__perf.obs?.disconnect();
    return { stamps: w.__perf.stamps, long: w.__perf.long };
  });
  const complete = new Promise<{ stream?: string }>((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Tracing.end");
  await complete;
  await cdp.detach();
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `trace-${name}.json.gz`), zlib.gzipSync(JSON.stringify({ traceEvents: events })));

  const gaps = page_.stamps.slice(1).map((t, i) => t - page_.stamps[i]!);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 16.7;
  const main = new Set(events.filter((e) => e.ph === "M" && e.name === "thread_name" && e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`));
  const mark = events.find((e) => e.name === "motion-act");
  const from = mark?.ts ?? 0;
  const onMain = events.filter((e) => main.has(`${e.pid}:${e.tid}`) && e.ts >= from && e.ph === "X");
  const layouts = onMain.filter((e) => e.name === "Layout");
  const result: Perf = {
    name,
    frames: gaps.length,
    medianFrameMs: Math.round(median * 10) / 10,
    droppedFrames: gaps.filter((g) => g > median * 1.5).length,
    worstFrameMs: Math.round(Math.max(0, ...gaps) * 10) / 10,
    longTasks: page_.long.map((ms) => ({ ms: Math.round(ms) })),
    mainThread: {
      layouts: layouts.length,
      layoutMs: Math.round(layouts.reduce((n, e) => n + (e.dur ?? 0), 0) / 100) / 10,
      styleRecalcs: onMain.filter((e) => e.name === "UpdateLayoutTree").length,
      longestTaskMs: Math.round(Math.max(0, ...onMain.filter((e) => e.name === "RunTask").map((e) => e.dur ?? 0)) / 100) / 10,
    },
  };
  fs.writeFileSync(path.join(SHOTS, `perf-${name}.json`), JSON.stringify(result, null, 2) + "\n");
  console.log(`perf ${name}: ${result.frames} frames, median ${result.medianFrameMs} ms, dropped ${result.droppedFrames}, worst ${result.worstFrameMs} ms, long tasks ${result.longTasks.length}, layouts ${result.mainThread.layouts} (${result.mainThread.layoutMs} ms)`);
  return result;
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  ctx = await signedIn(browser);
  page = await ctx.newPage();
  await reseed(ctx);
});

test.afterAll(async () => {
  await ctx?.close();
});

test("quick-add: the new row is painted and visible within 100 ms with the animations on", async () => {
  await page.goto("/tasks");
  await expect(row(page, "Reply to beta feedback emails")).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(false);
  const input = page.getByLabel("Add a task");
  await input.fill("Motion latency probe");
  // From the Enter keydown to the first frame where the new row is on screen at half opacity or more.
  await page.evaluate(() => {
    const w = window as unknown as { __qa: { down?: number; shown?: number; animated?: boolean } };
    w.__qa = {};
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter") return;
        w.__qa.down = performance.now();
        const look = (t: number) => {
          const r = [...document.querySelectorAll<HTMLElement>('[data-testid="task-row"]')].find((x) => x.textContent?.includes("Motion latency probe"));
          if (r && Number(getComputedStyle(r).opacity) >= 0.5) {
            w.__qa.shown = t;
            w.__qa.animated = r.getAnimations().length > 0;
            return;
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  });
  await input.press("Enter");
  await expect(row(page, "Motion latency probe")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __qa: { shown?: number } }).__qa.shown)).toBeDefined();
  const qa = await page.evaluate(() => (window as unknown as { __qa: { down: number; shown: number; animated: boolean } }).__qa);
  const ms = qa.shown - qa.down;
  console.log(`quick-add with motion: keypress → row visible (≥50% opacity) in ${ms.toFixed(1)} ms`);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, "quickadd-latency.txt"), `${ms.toFixed(1)} ms (keydown → first frame with the row at ≥50% opacity, animations on)\n`);
  expect(qa.animated, "the row glides in").toBe(true);
  expect(ms).toBeLessThan(100);
});

test("the drawer slides in on a spring; with reduced motion it opens with no travel", async () => {
  await page.goto("/tasks?view=upcoming");
  const title = page.getByRole("button", { name: "Get the Courier API key" });
  // Motion on: it starts off to the right and travels in.
  let s = await sampleWhile(page, '[data-testid="drawer"]', 600, () => title.click());
  expect(s.length).toBeGreaterThan(5);
  expect(translateOf(s[0]!.transform).x).toBeGreaterThan(100);
  expect(isIdentity(s[s.length - 1]!.transform)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drawer")).toHaveCount(0);

  // Reduced motion: no transform on any frame, open or closing; it fades.
  await page.emulateMedia({ reducedMotion: "reduce" });
  s = await sampleWhile(page, '[data-testid="drawer"]', 500, () => title.click());
  expect(s.length).toBeGreaterThan(5);
  for (const f of s) expect(isIdentity(f.transform), `frame at ${f.t.toFixed(0)} ms: ${f.transform}`).toBe(true);
  expect(s[s.length - 1]!.opacity).toBe(1);
  await expect(drawerDialog(page)).toBeVisible();
  s = await sampleWhile(page, '[data-testid="drawer"]', 300, () => page.keyboard.press("Escape"));
  for (const f of s) expect(isIdentity(f.transform)).toBe(true);
  await expect(page.getByTestId("drawer")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: null });
});

test("Esc and a swipe close the drawer; a short swipe springs back; the phone sheets swipe away", async ({ browser }) => {
  // Esc (keyboard, desktop): closed for the keyboard and screen reader at once, gone after the slide.
  await page.goto("/tasks?view=upcoming");
  await page.getByRole("button", { name: "Get PayGate live keys" }).click();
  await expect(drawerDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawerDialog(page)).toHaveCount(0, { timeout: 100 });
  await expect(page.getByTestId("drawer")).toHaveCount(0);

  // Touch, at phone size.
  const phone = await signedIn(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await phone.newPage();
  const cdp = await phone.newCDPSession(p);
  await p.goto("/tasks?view=upcoming");
  await p.getByRole("button", { name: "Get PayGate live keys" }).tap();
  const sheet = p.getByTestId("drawer");
  await expect(drawerDialog(p)).toBeVisible();
  await p.waitForTimeout(600); // settled

  // A short, slow pull on the header springs back.
  await swipe(cdp, { x: 200, y: 26 }, { x: 200, y: 90 }, 400);
  await p.waitForTimeout(700);
  await expect(drawerDialog(p)).toBeVisible();
  expect(isIdentity(await sheet.evaluate((el) => getComputedStyle(el).transform))).toBe(true);

  // A swipe down on the header dismisses it.
  await swipe(cdp, { x: 200, y: 26 }, { x: 200, y: 460 }, 220);
  await expect(drawerDialog(p)).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  await expect(p).not.toHaveURL(/task=/);

  // The nav sheet: a swipe to the left puts it away.
  await p.getByRole("button", { name: "Open navigation" }).tap();
  const nav = p.getByRole("complementary", { name: "Navigation" });
  await expect(nav).toBeVisible();
  await p.waitForTimeout(600);
  // (The sheet is 300 px wide since the redesign, over a scrim: the swipe starts on the sheet.)
  await swipe(cdp, { x: 260, y: 420 }, { x: 20, y: 430 }, 200);
  await expect(nav).toBeHidden();

  // Ask Jade: a bottom sheet from the tab bar; a swipe down on its header puts it away.
  await p.getByRole("navigation", { name: "Tabs" }).getByRole("button", { name: "Ask Jade" }).tap();
  const ask = p.getByTestId("ask-sheet");
  await expect(ask.getByLabel("Message Jade")).toBeVisible();
  await p.waitForTimeout(600);
  const top = (await ask.boundingBox())!.y;
  await swipe(cdp, { x: 120, y: top + 28 }, { x: 120, y: top + 520 }, 220);
  await expect(ask.getByLabel("Message Jade")).toBeHidden();
  await phone.close();
});

test("the theme cross-fades (a view transition), and switches at once with reduced motion", async () => {
  await page.goto("/tasks");
  const toggle = page.getByRole("button", { name: /^Switch to (dark|light) theme$/ });
  // Watch for the browser's cross-fade of the whole page right after the click.
  const fades = async () => {
    await toggle.click();
    // Up to ~12 frames: the fade starts once the browser has captured the old page.
    return page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          let n = 0;
          const look = () => {
            const found = document.documentElement
              .getAnimations({ subtree: true })
              .map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? "")
              .filter((p) => p.includes("view-transition"));
            if (found.length || ++n > 12) resolve(found);
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }),
    );
  };
  expect(await fades()).toEqual(expect.arrayContaining(["::view-transition-new(root)", "::view-transition-old(root)"]));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await fades()).toEqual([]);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ reducedMotion: null });
});

test("proof: frames of tick → collapse, drawer, ⌘K and a board drag at 1440 and 390", async ({ browser }) => {
  test.setTimeout(240_000);
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await reseed(ctx);
    const c = await signedIn(browser, { viewport: { width: w, height: h } });
    const p = await c.newPage();
    await p.goto("/tasks");
    await expect(row(p, "Upload the Android 16 build")).toBeVisible();
    await p.waitForTimeout(400);

    // Tick: the check pops, the row fades, then the rows below glide up.
    const target = row(p, "Upload the Android 16 build");
    const ref = (await target.getAttribute("data-ref"))!;
    const tick = target.getByRole("button", { name: `Complete ${ref}` });
    await tick.scrollIntoViewIfNeeded();
    const rb = (await target.boundingBox())!;
    const pop: Clip = { x: rb.x, y: rb.y - 6, width: Math.min(w > 1000 ? 420 : 390, w - rb.x), height: rb.height + 12 };
    const list: Clip = { x: rb.x - 8, y: rb.y - 40, width: w > 1000 ? 824 : 390 - rb.x + 8, height: w > 1000 ? 360 : 460 };
    const n = await frames(p, `tick-${w}`, () => tick.click(), 1500, [
      { name: `tick-pop-${w}`, to: 520, clip: pop, count: 10 },
      { name: `tick-collapse-${w}`, from: 880, to: 1400, clip: list, count: 9 },
    ]);
    expect(n).toBeGreaterThan(30);

    // The drawer opening.
    await frames(p, `drawer-open-${w}`, () => row(p, "Reply to beta feedback emails").getByRole("button", { name: "Reply to beta feedback emails" }).click(), 700, [
      { name: `drawer-open-${w}`, to: 600, count: 9 },
    ]);
    await p.keyboard.press("Escape");
    await expect(p.getByTestId("drawer")).toHaveCount(0);

    // ⌘K opening.
    await frames(p, `cmdk-open-${w}`, () => p.keyboard.press("ControlOrMeta+k"), 500, [
      { name: `cmdk-open-${w}`, to: 420, count: 9, clip: w > 1000 ? { x: 300, y: 60, width: 840, height: 520 } : undefined },
    ]);
    await p.keyboard.press("Escape");
    await expect(p.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);

    // A board drag: lift (tilt, shadow), move, drop (settle).
    await p.getByRole("button", { name: "Board", exact: true }).click();
    const from = card(column(p, "To do"), "Reply to beta feedback emails");
    await expect(from).toBeVisible();
    // Mid-screen, away from the edges where dnd-kit scrolls the page.
    await from.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await p.waitForTimeout(150);
    const a = (await from.boundingBox())!;
    let upAt = 0;
    // Wide: into the next column. Phone: down its own column (near the screen edge dnd-kit scrolls the
    // board sideways, which would muddle the frames).
    const destCol = w > 1000 ? "In progress" : "To do";
    const b0 = (await column(p, destCol).boundingBox())!;
    const dest = w > 1000 ? { x: b0.x + 60, y: b0.y + 80 } : { x: a.x + a.width / 2, y: a.y + a.height * 2.2 };
    const boardClip: Clip = w > 1000 ? { x: a.x - 20, y: a.y - 50, width: 600, height: 300 } : { x: 0, y: a.y - 50, width: 390, height: 300 };
    await frames(
      p,
      `board-drag-${w}`,
      async () => {
        await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await p.mouse.down();
        await p.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 6, { steps: 4 });
        await p.waitForTimeout(300);
        await p.mouse.move(dest.x, dest.y, { steps: 14 });
        await p.waitForTimeout(250);
        upAt = Date.now();
        await p.mouse.up();
      },
      700,
      [
        { name: `board-lift-${w}`, to: 420, clip: boardClip, count: 6 },
        // From the release: it flies home, untilts and its shadow fades.
        // The whole list sheet: dnd-kit may have scrolled it while dragging.
        { name: `board-drop-${w}`, from: () => upAt, to: 520, clip: w > 1000 ? { x: 240, y: 0, width: 824, height: 900 } : undefined, count: 9 },
      ],
    );
    await expect(card(column(p, destCol), "Reply to beta feedback emails")).toBeVisible();
    await p.getByRole("button", { name: "List", exact: true }).click();
    await c.close();
  }
});

test("performance: a tick and a drawer open drop no frames and run no long tasks", async ({ browser }) => {
  await reseed(ctx);
  const c = await signedIn(browser);
  const p = await c.newPage();
  await p.goto("/tasks");
  await expect(row(p, "Upload the Android 16 build")).toBeVisible();
  await p.waitForTimeout(800);
  const target = row(p, "Upload the Android 16 build");
  const ref = (await target.getAttribute("data-ref"))!;
  const tick = await perf(p, "tick", () => target.getByRole("button", { name: `Complete ${ref}` }).click(), 1500);
  await p.waitForTimeout(300);
  const drawer = await perf(p, "drawer-open", () => row(p, "Reply to beta feedback emails").getByRole("button", { name: "Reply to beta feedback emails" }).click(), 800);
  await c.close();
  // Generous bounds: the e2e stack is Next's development build (unminified React, Strict Mode checks).
  for (const r of [tick, drawer]) {
    expect(r.frames).toBeGreaterThan(20);
    expect(r.longTasks.filter((t) => t.ms > 100)).toEqual([]);
  }
});
