import { describe, expect, it } from "vitest";
import { goTarget } from "./shortcuts";
import { LEGACY_REDIRECTS, legacyTarget, taskView } from "./routes";

describe("legacyTarget: old links land on the new screens", () => {
  it("keeps the query string", () => {
    expect(legacyTarget("/today", "?task=ORB-1")).toBe("/now?task=ORB-1");
    expect(legacyTarget("/upcoming", "?task=LUM-1")).toBe("/tasks?view=upcoming&task=LUM-1");
  });
  it("maps each old address", () => {
    expect(legacyTarget("/today", "")).toBe("/now");
    expect(legacyTarget("/mission", "")).toBe("/now");
    expect(legacyTarget("/review", "")).toBe("/inbox");
    expect(legacyTarget("/upcoming", "")).toBe("/tasks?view=upcoming");
    expect(legacyTarget("/settings", "")).toBe("/settings/account");
    expect(legacyTarget("/today/", "")).toBe("/now");
  });
  it("leaves current addresses alone", () => {
    expect(legacyTarget("/p/ORBIT", "")).toBeNull();
    expect(legacyTarget("/now", "?task=ORB-1")).toBeNull();
    expect(legacyTarget("/settings/billing", "")).toBeNull();
    expect(legacyTarget("/inbox", "")).toBeNull();
  });
  it("the preset view wins over a stray one", () => {
    expect(legacyTarget("/upcoming", "?view=today")).toBe("/tasks?view=upcoming");
  });
  it("lists every redirect once", () => {
    expect(new Set(LEGACY_REDIRECTS.map((r) => r.source)).size).toBe(LEGACY_REDIRECTS.length);
  });
});

describe("taskView", () => {
  it("defaults to today", () => {
    expect(taskView(null)).toBe("today");
    expect(taskView("nope")).toBe("today");
    expect(taskView("nodate")).toBe("nodate");
    expect(taskView("upcoming")).toBe("upcoming");
  });
});

describe("goTarget: G then a key", () => {
  it("goes to the new screens", () => {
    expect(goTarget("n")).toBe("/now");
    expect(goTarget("I")).toBe("/inbox");
    expect(goTarget("a")).toBe("/agents");
    expect(goTarget("t")).toBe("/tasks");
    expect(goTarget("s")).toBe("/settings/account");
    expect(goTarget("p")).toBe("projects");
    expect(goTarget("u")).toBeNull();
    expect(goTarget("x")).toBeNull();
  });
});
