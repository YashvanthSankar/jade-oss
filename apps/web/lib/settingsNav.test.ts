import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS, sectionById, visibleSections } from "./settingsNav";

/** Settings (redesign Task 7): one page per topic, shown by role, plan and server. */
const ids = (ctx: Parameters<typeof visibleSections>[0]) => visibleSections(ctx).map((s) => s.id);

describe("settings sections", () => {
  it("are in the agreed order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual(["account", "appearance", "workspace", "members", "agents", "billing", "webhooks", "ai", "requests", "admin"]);
    expect(SETTINGS_SECTIONS.find((s) => s.id === "agents")?.label).toBe("Agents & keys");
    expect(SETTINGS_SECTIONS.find((s) => s.id === "ai")?.label).toBe("Ask Jade AI");
  });

  it("a viewer sees Account, Appearance and Members (read-only) only", () => {
    expect(ids({ role: "viewer", hosted: true, serverAdmin: false })).toEqual(["account", "appearance", "members"]);
    expect(ids({ role: "viewer", hosted: false, serverAdmin: false })).toEqual(["account", "appearance", "members"]);
  });

  it("a hosted owner sees Billing, not Requests; a self-hosted owner sees Requests, not Billing", () => {
    const hosted = ids({ role: "owner", hosted: true, serverAdmin: false });
    expect(hosted).toContain("billing");
    expect(hosted).not.toContain("requests");
    const self = ids({ role: "owner", hosted: false, serverAdmin: false });
    expect(self).toContain("requests");
    expect(self).not.toContain("billing");
    expect(self).toEqual(["account", "appearance", "workspace", "members", "agents", "webhooks", "ai", "requests"]);
  });

  it("a member sees the workspace's pages but not Webhooks or Requests", () => {
    expect(ids({ role: "member", hosted: true, serverAdmin: false })).toEqual(["account", "appearance", "workspace", "members", "agents", "billing", "ai"]);
  });

  it("only the server admin sees Admin", () => {
    expect(ids({ role: "owner", hosted: true, serverAdmin: true })).toContain("admin");
    expect(ids({ role: "viewer", hosted: true, serverAdmin: true })).toContain("admin");
    expect(ids({ role: "owner", hosted: true, serverAdmin: false })).not.toContain("admin");
    // Self-hosted: no billing, so no billing admin.
    expect(ids({ role: "owner", hosted: false, serverAdmin: true })).not.toContain("admin");
  });

  it("an unknown id is no section (the page shows a 404)", () => {
    expect(sectionById("nope")).toBeNull();
    expect(sectionById("billing")?.label).toBe("Billing");
  });
});
