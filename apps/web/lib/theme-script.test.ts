import { describe, expect, it } from "vitest";
import { isSitePath, SITE_PATH_SOURCE, THEME_SCRIPT } from "./theme-script";

describe("the public site is light only (Ruling 49)", () => {
  it("knows which paths are the site", () => {
    for (const p of ["/", "/docs", "/docs/", "/docs/agents/mcp", "/pricing", "/security", "/terms", "/privacy", "/refunds", "/contact", "/shipping", "/status", "/status/", "/product/claims", "/login", "/signin", "/signup", "/setup", "/onboarding", "/invite/abc123"]) expect(isSitePath(p), p).toBe(true);
    for (const p of ["/today", "/settings", "/product", "/invite", "/loginx", "/docsx", "/p/ORB", "/pricingx", "/settings/billing", "/trash"]) expect(isSitePath(p), p).toBe(false);
  });
  it("the inline script uses the same rule and bails out before applying a theme", () => {
    expect(THEME_SCRIPT).toContain(JSON.stringify(SITE_PATH_SOURCE));
    expect(THEME_SCRIPT.indexOf("removeAttribute('data-theme');return;")).toBeLessThan(THEME_SCRIPT.indexOf("function a()"));
  });
});
