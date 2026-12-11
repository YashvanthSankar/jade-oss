import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { commandMode, defaultChoice, labelMatches, nextColor, projectErrorText, rankTasks, suggestKey, taskScore } from "./command";
import { project, task } from "./test-fixtures";

const uns = project({ key: "UNS" });
const prm = project({ key: "PRM" });

describe("⌘K task ranking", () => {
  const relay = task(uns, { number: 33, ref: "UNS-33", title: "Get the Courier API key" });
  const moon = task(uns, { number: 28, ref: "UNS-28", title: "Get PayGate live keys" });
  const u3 = task(uns, { number: 3, ref: "UNS-3", title: "Upload the Android 16 build" });
  const beta = task(prm, { number: 9, ref: "PRM-9", title: "Reply to beta feedback emails" });
  const all = [relay, moon, u3, beta];

  it("puts an exact ref first, before refs that only start with it", () => {
    expect(rankTasks("uns-3", all)[0]).toBe(u3);
    expect(rankTasks("UNS-3", all).map((t) => t.ref)).toEqual(["UNS-3", "UNS-33"]);
  });

  it("then title prefix, then word prefix / substring, then fuzzy", () => {
    expect(taskScore("get", relay)).toBe(1);
    expect(taskScore("courier", relay)).toBe(2);
    expect(taskScore("ourier", relay)).toBe(3);
    expect(taskScore("api courier", relay)).toBe(3);
    const f = taskScore("corier", relay)!;
    expect(f).toBeGreaterThanOrEqual(4);
    expect(f).toBeLessThan(5);
    expect(rankTasks("get", all).map((t) => t.ref)).toEqual(["UNS-28", "UNS-33"]); // shorter title first within a tier
    expect(rankTasks("keys", all)[0]).toBe(moon);
  });

  it("finds nothing for unrelated text, scattered letters, or an empty query", () => {
    expect(rankTasks("zzzq", all)).toEqual([]);
    expect(taskScore("gts", { ref: "X-1", title: "Upload the Android 16 build and new Play listing assets" })).toBeNull();
    expect(taskScore("get", { ref: "X-1", title: "Upload the Android 16 build and new Play listing assets" })).toBeNull();
    expect(rankTasks("   ", all)).toEqual([]);
  });

  it("puts open tasks before done ones in the same tier", () => {
    const done = task(uns, { ref: "UNS-50", number: 50, title: "Get coffee", status: "done" });
    const open = task(uns, { ref: "UNS-51", number: 51, title: "Get coffee beans" });
    expect(rankTasks("get coffee", [done, open])[0]).toBe(open);
  });

  it("caps the list", () => {
    expect(rankTasks("g", Array.from({ length: 20 }, () => task(uns, { title: "Go" })), 8)).toHaveLength(8);
  });
});

describe("commandMode", () => {
  it("a leading ? asks Jade; anything else searches", () => {
    expect(commandMode("?plan my day")).toBe("ask");
    expect(commandMode("  ? what's late")).toBe("ask");
    expect(commandMode("?")).toBe("ask");
    expect(commandMode("orb")).toBe("search");
    expect(commandMode("")).toBe("search");
    expect(commandMode("what? now")).toBe("search");
  });
});

describe("labelMatches", () => {
  it("matches substrings, words and in-order letters", () => {
    expect(labelMatches("", "New task")).toBe(true);
    expect(labelMatches("proj", "New project")).toBe(true);
    expect(labelMatches("np", "New project")).toBe(true);
    expect(labelMatches("theme", "New project")).toBe(false);
  });
});

describe("suggestKey", () => {
  it("takes the first three letters of one word, initials of several", () => {
    expect(suggestKey("Unsung")).toBe("UNS");
    expect(suggestKey("Prism Desk")).toBe("PD");
    expect(suggestKey("my big new side project")).toBe("MBNS");
    expect(suggestKey("  ")).toBe("");
    expect(suggestKey("2027 plans")).toBe("PLA");
    expect(suggestKey("Café ops")).toBe("CO");
  });
  it("adds a digit when the key is taken", () => {
    expect(suggestKey("Unsung", new Set(["UNS"]))).toBe("UNS2");
    expect(suggestKey("Unsung", new Set(["UNS", "UNS2"]))).toBe("UNS3");
  });
  it("always gives a valid key for a usable name", () => {
    for (const n of ["A", "x y", "Q1 2027", "Ünïcode name"]) expect(suggestKey(n)).toMatch(/^[A-Z][A-Z0-9]{1,4}$/);
  });
});

describe("nextColor", () => {
  it("picks the first palette colour not in use, never the Inbox grey", () => {
    expect(nextColor(["#8a8984"])).toBe("#b45309");
    expect(nextColor(["#B45309", "#0f766e"])).toBe("#be185d");
  });
});

describe("defaultChoice (what ↵ runs)", () => {
  const groups = (taskScores: number[]) => [
    { group: "Ask Jade", items: [{ value: "ask", text: "Ask x" }] },
    { group: "Actions", items: [{ value: "act:new-project", text: "New project create" }] },
    { group: "Go to", items: [{ value: "go:/today", text: "Today" }] },
    { group: "Tasks", items: taskScores.map((s, i) => ({ value: `task:${i}`, text: "t", score: s })) },
  ];
  it("an exact ref wins over everything", () => {
    expect(defaultChoice("uns-8", groups([2, 0]))).toBe("task:1");
  });
  it("then an action or place whose name starts with the query", () => {
    expect(defaultChoice("new proj", groups([3]))).toBe("act:new-project");
    expect(defaultChoice("project", groups([]))).toBe("act:new-project");
    expect(defaultChoice("tod", groups([]))).toBe("go:/today");
  });
  it("then a task matched by title, else Ask Jade", () => {
    expect(defaultChoice("paygate", groups([2]))).toBe("task:0");
    expect(defaultChoice("plan my week", groups([4.3]))).toBe("ask");
    expect(defaultChoice("plan my week", groups([]))).toBe("ask");
  });
  it("with no query, the first row", () => {
    expect(defaultChoice("", groups([]))).toBe("ask");
  });
});

describe("projectErrorText", () => {
  const conflict = (code: string) => new ApiError(409, "conflict", { body: { error: "conflict", code } });
  it("a taken key reads the same whether the check or the unique index caught it", () => {
    expect(projectErrorText(conflict("key_taken"))).toBe("That key is already used. Try another.");
    expect(projectErrorText(conflict("duplicate"))).toBe("That key is already used. Try another.");
  });
  it("other failures in plain words", () => {
    expect(projectErrorText(new ApiError(403, "forbidden"))).toBe("You can't create projects in this workspace.");
    expect(projectErrorText(new ApiError(0, "network"))).toBe("Couldn't reach Jade. Try again.");
    expect(projectErrorText(new Error("x"))).toBe("Couldn't create the project. Try again.");
  });
});
