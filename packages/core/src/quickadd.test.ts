import { describe, expect, it } from "vitest";
import { parseQuickAdd, parseQuickAddDraft } from "./quickadd.js";

const projects = [
  { id: "p-uns", key: "UNS", name: "Unsung" },
  { id: "p-pro", key: "PRO", name: "Prism" },
];
const today = new Date(2026, 11, 8, 10, 0, 0); // 2026-12-08 local
const ctx = { projects, today };

describe("parseQuickAdd", () => {
  it("parses due date, priority and title", () => {
    const r = parseQuickAdd("email the lawyer about trademarks friday high priority", ctx);
    expect(r).toEqual({
      title: "Email the lawyer about trademarks",
      projectId: null,
      due: "2026-12-11",
      priority: 3,
      labels: [],
      assignee: null,
    });
  });
  it("extracts #labels", () => {
    const r = parseQuickAdd("#legal call lawyer", ctx);
    expect(r?.labels).toEqual(["legal"]);
    expect(r?.title).toBe("Call lawyer");
  });
  it("matches project by name prefix", () => {
    const r = parseQuickAdd("prism: fix signup typo", ctx);
    expect(r?.projectId).toBe("p-pro");
    expect(r?.title).toBe("Fix signup typo");
  });
  it("matches project by key prefix", () => {
    expect(parseQuickAdd("UNS: renew keys", ctx)?.projectId).toBe("p-uns");
    expect(parseQuickAdd("uns: renew keys", ctx)?.projectId).toBe("p-uns");
  });
  it("returns null with no title", () => {
    expect(parseQuickAdd("tomorrow", ctx)).toBeNull();
    expect(parseQuickAdd("   ", ctx)).toBeNull();
    expect(parseQuickAdd("#x urgent", ctx)).toBeNull();
  });
  it("keeps unknown prefix in title", () => {
    const r = parseQuickAdd("foo: bar", ctx);
    expect(r?.projectId).toBeNull();
    expect(r?.title).toBe("Foo: bar");
  });
  it("priority words, last wins", () => {
    expect(parseQuickAdd("fix thing urgent", ctx)?.priority).toBe(4);
    expect(parseQuickAdd("fix thing asap", ctx)?.priority).toBe(4);
    expect(parseQuickAdd("fix thing important", ctx)?.priority).toBe(3);
    expect(parseQuickAdd("fix thing medium priority", ctx)?.priority).toBe(2);
    expect(parseQuickAdd("fix thing low", ctx)?.priority).toBe(1);
    expect(parseQuickAdd("fix thing", ctx)?.priority).toBe(0);
    expect(parseQuickAdd("low priority then urgent priority fix thing", ctx)?.priority).toBe(4);
    expect(parseQuickAdd("fix thing low priority", ctx)?.title).toBe("Fix thing");
  });
  it("uses local dates", () => {
    const r = parseQuickAdd("tomorrow buy milk", ctx);
    expect(r?.due).toBe("2026-12-09");
    expect(r?.title).toBe("Buy milk");
  });
  it("removes a preceding on/by/due", () => {
    const r = parseQuickAdd("send report by friday", ctx);
    expect(r?.due).toBe("2026-12-11");
    expect(r?.title).toBe("Send report");
  });
  it("does not turn bare numbers into dates", () => {
    for (const [text, title] of <[string, string][]>[
      ["send beta invite batch 3", "Send beta invite batch 3"],
      ["watch review of build 52", "Watch review of build 52"],
      ["upload android 16 build", "Upload android 16 build"],
    ]) {
      const r = parseQuickAdd(text, ctx);
      expect(r?.due).toBeNull();
      expect(r?.title).toBe(title);
    }
  });
  it("accepts explicit dates", () => {
    expect(parseQuickAdd("pay tax on dec 23", ctx)?.due).toBe("2026-12-23");
    expect(parseQuickAdd("pay tax 2026-12-20", ctx)?.due).toBe("2026-12-20");
  });

  it("bare priority words only count as the trailing word", () => {
    expect(parseQuickAdd("fix low battery warning", ctx)).toMatchObject({ title: "Fix low battery warning", priority: 0 });
    expect(parseQuickAdd("important notes for the lawyer call", ctx)).toMatchObject({ title: "Important notes for the lawyer call", priority: 0 });
    expect(parseQuickAdd("review high availability setup", ctx)).toMatchObject({ title: "Review high availability setup", priority: 0 });
    expect(parseQuickAdd("call the bank tomorrow urgent", ctx)).toMatchObject({ title: "Call the bank", priority: 4, due: "2026-12-09" });
    expect(parseQuickAdd("ship it asap #launch", ctx)).toMatchObject({ title: "Ship it", priority: 4, labels: ["launch"] });
    expect(parseQuickAdd("task none", ctx)).toMatchObject({ title: "Task none", priority: 0 });
  });
  it("3-letter weekdays need a cue or must be last", () => {
    expect(parseQuickAdd("sat solver bug", ctx)).toMatchObject({ title: "Sat solver bug", due: null });
    expect(parseQuickAdd("fix mon parser", ctx)?.due).toBeNull();
    expect(parseQuickAdd("call mom sat", ctx)).toMatchObject({ title: "Call mom", due: "2026-12-12" });
    expect(parseQuickAdd("pay rent by fri", ctx)).toMatchObject({ title: "Pay rent", due: "2026-12-11" });
  });
  it("reads the prototype's example line", () => {
    expect(parseQuickAdd("call the lawyer friday high #legal", ctx)).toEqual({
      title: "Call the lawyer",
      projectId: null,
      due: "2026-12-11",
      priority: 3,
      labels: ["legal"],
      assignee: null,
    });
  });
});

describe("parseQuickAddDraft", () => {
  it("keeps what it read even when no title is left yet", () => {
    expect(parseQuickAddDraft("uns: friday high #legal", ctx)).toEqual({
      title: "",
      projectId: "p-uns",
      due: "2026-12-11",
      priority: 3,
      labels: ["legal"],
      assignee: null,
    });
    expect(parseQuickAdd("uns: friday high #legal", ctx)).toBeNull();
  });
  it("matches parseQuickAdd when there is a title", () => {
    const line = "prism: fix signup typo tomorrow urgent #web";
    expect(parseQuickAddDraft(line, ctx)).toEqual(parseQuickAdd(line, ctx));
  });
});

describe("@assignee (Ruling 45)", () => {
  const agents = [
    { id: "k-claude", name: "Claude · unsung repo" },
    { id: "k-codex", name: "Codex" },
    { id: "k-c2", name: "Claude · prism repo" },
  ];
  const actx = { projects, today, agents };

  it("no token: nobody (new tasks are unassigned)", () => {
    expect(parseQuickAdd("fix login", actx)?.assignee).toBeNull();
  });
  it("@me is the person typing, any case, and leaves the title", () => {
    const r = parseQuickAdd("fix login @Me tomorrow", actx)!;
    expect(r.assignee).toEqual({ kind: "me" });
    expect(r.title).toBe("Fix login");
    expect(r.due).toBe("2026-12-09");
  });
  it("@<agent> by name prefix or a whole word of the name", () => {
    expect(parseQuickAdd("@codex fix login", actx)?.assignee).toEqual({ kind: "agent", agentId: "k-codex", name: "Codex" });
    expect(parseQuickAdd("@cod fix login", actx)?.assignee).toMatchObject({ agentId: "k-codex" });
    expect(parseQuickAdd("fix login @unsung", actx)?.assignee).toMatchObject({ agentId: "k-claude" });
    const one = parseQuickAdd("@claude fix login", { projects, today, agents: agents.slice(0, 2) })!;
    expect(one.assignee).toEqual({ kind: "agent", agentId: "k-claude", name: "Claude · unsung repo" });
    expect(one.title).toBe("Fix login");
  });
  it("an exact full name wins over prefixes", () => {
    const r = parseQuickAdd("@claude x", { projects, today, agents: [{ id: "a", name: "Claude" }, { id: "b", name: "Claude · other" }] });
    expect(r?.assignee).toMatchObject({ agentId: "a" });
  });
  it("ambiguous or unknown → nobody, name kept for the chip, and the @word stays in the title", () => {
    expect(parseQuickAdd("@claude fix login", actx)).toMatchObject({ assignee: { kind: "unknown", name: "claude" }, title: "@claude fix login" });
    expect(parseQuickAdd("@bob fix login", actx)?.assignee).toEqual({ kind: "unknown", name: "bob" });
    expect(parseQuickAdd("@bob fix login", ctx)?.assignee).toEqual({ kind: "unknown", name: "bob" });
    expect(parseQuickAdd("reply to @john about the invoice", actx)).toMatchObject({ title: "Reply to @john about the invoice", assignee: { kind: "unknown", name: "john" } });
  });
  it("only resolved tokens leave the title; a resolved one wins over unknown ones, wherever they are", () => {
    expect(parseQuickAdd("reply to @john @codex", actx)).toMatchObject({ title: "Reply to @john", assignee: { agentId: "k-codex" } });
    expect(parseQuickAdd("@codex reply to @john", actx)).toMatchObject({ title: "Reply to @john", assignee: { agentId: "k-codex" } });
    expect(parseQuickAdd("ping @john @me", actx)).toMatchObject({ title: "Ping @john", assignee: { kind: "me" } });
  });
  it("an email address is not a token; the last resolved token wins; a lone resolved token has no title", () => {
    const r = parseQuickAdd("email bob@example.com", actx)!;
    expect(r.title).toBe("Email bob@example.com");
    expect(r.assignee).toBeNull();
    expect(parseQuickAdd("@me @codex fix", actx)?.assignee).toMatchObject({ agentId: "k-codex" });
    expect(parseQuickAdd("@codex", actx)).toBeNull();
    expect(parseQuickAdd("@bob", actx)?.title).toBe("@bob");
  });
});
