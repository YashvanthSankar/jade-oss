import path from "node:path";
import { defineConfig } from "@playwright/test";

// `npm run smoke`: the production smoke test (e2e/smoke.spec.ts) against a deployed Jade. Starts nothing.
//   SMOKE_URL=https://jade.example.com SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke
// No traces (they would record the password and the agent key); a screenshot only when a step fails.
const url = process.env.SMOKE_URL?.replace(/\/+$/, "");
if (!url) throw new Error("Set SMOKE_URL to the deployed app, e.g. SMOKE_URL=https://jade.example.com");
const repoRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  testDir: "./e2e",
  testMatch: "smoke.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  outputDir: path.join(repoRoot, "test-results", "smoke"),
  use: {
    baseURL: url,
    channel: "chrome", // the system Chrome; no browser download
    viewport: { width: 1440, height: 900 },
    trace: "off",
    screenshot: "only-on-failure",
  },
});
