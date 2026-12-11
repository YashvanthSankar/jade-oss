import path from "node:path";
import { defineConfig } from "@playwright/test";
import { E2E } from "./e2e/ports";

// The e2e run starts its own stack (scripts/dev.sh) on other ports with a fresh database,
// so it never touches a running `npm run dev` or its data.
// (Defaults 3100/3101, 3110/3111 and 3112; e2e/ports.ts lets a second checkout use its own.)
const WEB_PORT = E2E.web;
const API_PORT = E2E.api;
// A second, hosted stack (Task 26: JADE_HOSTED=1, public sign-up) for the accounts spec, on its own database.
const HOSTED_WEB_PORT = E2E.hostedWeb;
const HOSTED_API_PORT = E2E.hostedApi;
// Task 27: a fake Razorpay (e2e/fake-razorpay.mjs) for the hosted stack's billing; never the real one.
const FAKE_RAZORPAY_PORT = E2E.fakeRazorpay;
const repoRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  testDir: "./e2e",
  // The production smoke test has its own config (playwright.smoke.config.ts, `npm run smoke`).
  testIgnore: ["**/smoke.spec.ts"],
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  outputDir: path.join(repoRoot, "test-results"),
  use: {
    channel: "chrome", // the system Chrome; no browser download
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    // Self-hosted, as every spec before Task 26 ran: first-run setup, then password and invites.
    { name: "self-host", testIgnore: ["**/smoke.spec.ts", "**/y-accounts.spec.ts", "**/y-billing.spec.ts"], use: { baseURL: `http://localhost:${WEB_PORT}` } },
    // Hosted (Task 26): sign up by email code, onboarding, invites, switching workspaces; billing (Task 27).
    { name: "hosted", testMatch: ["**/y-accounts.spec.ts", "**/y-billing.spec.ts"], use: { baseURL: `http://localhost:${HOSTED_WEB_PORT}` } },
  ],
  // E2E_ONLY=self-host starts only the self-hosted stack (one spec run on two ports, e.g. 3110/3111).
  webServer: ([
    {
      command: "bash scripts/dev.sh",
      cwd: repoRoot,
      url: `http://localhost:${WEB_PORT}/api/healthz`,
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
      env: {
        WEB_PORT: String(WEB_PORT),
        API_PORT: String(API_PORT),
        DB_NAME: E2E.db,
        FRESH_DB: "1",
        NEXT_DIST_DIR: ".next-e2e",
        // metadataBase (Ruling 49): the landing's og:image must use this origin, not the localhost:3000 default.
        SITE_ORIGIN: `http://localhost:${WEB_PORT}`,
        // Ask Jade answers with the API's scripted test model (apps/api/src/ai/devMock.ts): no provider,
        // no real key. The API ignores this flag when NODE_ENV=production; dev.sh runs it as development.
        JADE_AI_MOCK: "1",
        JADE_HOSTED: "",
      },
    },
    {
      command: "bash scripts/dev.sh",
      cwd: repoRoot,
      url: `http://localhost:${HOSTED_WEB_PORT}/api/healthz`,
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: "pipe",
      env: {
        WEB_PORT: String(HOSTED_WEB_PORT),
        API_PORT: String(HOSTED_API_PORT),
        DB_NAME: E2E.hostedDb,
        FRESH_DB: "1",
        NEXT_DIST_DIR: ".next-e2e-hosted",
        SITE_ORIGIN: `http://localhost:${HOSTED_WEB_PORT}`,
        JADE_AI_MOCK: "1",
        JADE_HOSTED: "true",
        // The dev email outbox, readable at /api/v1/dev/outbox (never in production): the spec reads codes and invites there.
        JADE_DEV_OUTBOX: "1",
        // Billing (Task 27) against the fake Razorpay: test values only, never a real key.
        RAZORPAY_KEY_ID: "rzp_test_e2ekey01",
        RAZORPAY_KEY_SECRET: "e2ekeysecret0123456789",
        RAZORPAY_WEBHOOK_SECRET: "e2ewebhooksecret01",
        RAZORPAY_PLAN_SOLO: "plan_e2epro",
        RAZORPAY_PLAN_TEAM: "plan_e2eteam",
        RAZORPAY_PLAN_FOUNDER_SOLO: "plan_e2efpro",
        RAZORPAY_PLAN_FOUNDER_TEAM: "plan_e2efteam",
        RAZORPAY_PLAN_TEST: "plan_e2etest",
        JADE_RAZORPAY_API_BASE: `http://localhost:${FAKE_RAZORPAY_PORT}/v1`,
      },
    },
    {
      command: "node apps/web/e2e/fake-razorpay.mjs",
      cwd: repoRoot,
      url: `http://localhost:${FAKE_RAZORPAY_PORT}/health`,
      timeout: 30_000,
      reuseExistingServer: false,
      stdout: "pipe",
      env: { FAKE_RZP_PORT: String(FAKE_RAZORPAY_PORT), FAKE_RZP_WEBHOOK_URL: `http://localhost:${HOSTED_API_PORT}/v1/billing/webhook` },
    },
  ] as const).filter((_, i) => process.env.E2E_ONLY !== "self-host" || i === 0),
});
