import { describe, expect, it } from "vitest";
import { dayAgo, daysLeft, keyEditLines, leftLabel, trashFinding } from "./trash";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-10T12:00:00Z");

describe("Trash (Task 28)", () => {
  it("counts the days a deleted task has left, never below zero", () => {
    expect(daysLeft(new Date(NOW).toISOString(), NOW)).toBe(30);
    expect(daysLeft(new Date(NOW - 2 * DAY).toISOString(), NOW)).toBe(28);
    expect(daysLeft(new Date(NOW - 29.5 * DAY).toISOString(), NOW)).toBe(1);
    expect(daysLeft(new Date(NOW - 31 * DAY).toISOString(), NOW)).toBe(0);
    expect([0, 1, 28].map(leftLabel)).toEqual(["Goes today", "1 day left", "28 days left"]);
  });

  it("says when, in days", () => {
    expect(dayAgo(new Date(NOW - 60_000).toISOString(), NOW)).toBe("today");
    expect(dayAgo(new Date(NOW - DAY).toISOString(), NOW)).toBe("yesterday");
    expect(dayAgo(new Date(NOW - 5 * DAY).toISOString(), NOW)).toBe("5 days ago");
  });

  it("sums up what it holds", () => {
    const x = {} as never;
    expect(trashFinding({ tasks: [], projects: [], memory: [] })).toBe("Nothing deleted or archived in the last 30 days.");
    expect(trashFinding({ tasks: [x, x], projects: [x], memory: [x] })).toBe("2 tasks · 1 project · 1 memory entry.");
    expect(trashFinding({ tasks: [], projects: [], memory: [x, x] })).toBe("2 memory entries.");
  });
});

describe("a key's History, in words (Task 28)", () => {
  it("names, access and projects", () => {
    expect(keyEditLines([{ field: "name", before: "Claude", after: "Claude · orbit-app" }])).toEqual(["Renamed from “Claude” to “Claude · orbit-app”"]);
    expect(keyEditLines([{ field: "scopes", before: ["tasks:read", "tasks:write"], after: ["tasks:read"] }])).toEqual(["Access: read and write → read only"]);
    expect(keyEditLines([{ field: "projects", before: ["ORB", "HUB"], after: ["ORB", "LUM", "HOM"], hiddenBefore: 0, hiddenAfter: 1 }])).toEqual([
      "Added LUM and HOM",
      "Removed HUB",
      "Added 1 project you can't see",
    ]);
  });
  it("all projects: the dropped list isn't spelled out; leaving it names the new list", () => {
    expect(
      keyEditLines([
        { field: "allProjects", before: false, after: true },
        { field: "projects", before: ["ORB"], after: [], hiddenBefore: 0, hiddenAfter: 0 },
      ]),
    ).toEqual(["Now reaches all projects, including new ones"]);
    expect(
      keyEditLines([
        { field: "allProjects", before: true, after: false },
        { field: "projects", before: [], after: ["LUM", "ORB"], hiddenBefore: 0, hiddenAfter: 2 },
      ]),
    ).toEqual(["No longer reaches all projects", "Now reaches only LUM, ORB and 2 projects you can't see"]);
  });
});
