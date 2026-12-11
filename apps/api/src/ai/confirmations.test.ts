import { describe, expect, it, vi } from "vitest";
import { CONFIRM_TTL_MS, createConfirmationStore, forUser } from "./confirmations.js";
import { devMockEnabled } from "./providers.js";
import { script } from "./devMock.js";

describe("confirmation store (Ruling 29)", () => {
  const make = () => {
    const clock = { t: new Date("2026-12-09T10:00:00Z") };
    return { clock, store: createConfirmationStore({ now: () => clock.t }) };
  };

  it("an agreement is per user, used once, and expires after 10 minutes", () => {
    const { clock, store } = make();
    expect(store.consume("u1", "k")).toBe(false);
    const exp = store.record("u1", "k");
    expect(exp.getTime() - clock.t.getTime()).toBe(CONFIRM_TTL_MS);
    expect(store.consume("u2", "k")).toBe(false);
    expect(store.consume("u1", "other")).toBe(false);
    expect(store.consume("u1", "k")).toBe(true);
    expect(store.consume("u1", "k")).toBe(false);

    store.record("u1", "k2");
    clock.t = new Date(clock.t.getTime() + CONFIRM_TTL_MS);
    expect(store.consume("u1", "k2")).toBe(false);
  });

  it("release gives a used agreement back (the call changed nothing), but not after expiry", () => {
    const { clock, store } = make();
    const mine = forUser(store, "u1");
    store.record("u1", "k");
    expect(mine.consume("k")).toBe(true);
    mine.release("k");
    expect(mine.consume("k")).toBe(true);
    mine.release("k");
    clock.t = new Date(clock.t.getTime() + CONFIRM_TTL_MS + 1);
    mine.release("k");
    expect(mine.consume("k")).toBe(false);
  });

  it("recording again restarts the 10 minutes; expired entries are swept", () => {
    const { clock, store } = make();
    store.record("u1", "k");
    clock.t = new Date(clock.t.getTime() + CONFIRM_TTL_MS - 1000);
    store.record("u1", "k");
    clock.t = new Date(clock.t.getTime() + 5000);
    expect(store.consume("u1", "k")).toBe(true);
    store.record("u1", "a");
    clock.t = new Date(clock.t.getTime() + CONFIRM_TTL_MS + 1);
    store.record("u1", "b");
    expect(store.size()).toBe(1);
  });
});

describe("the e2e mock model switch", () => {
  it("is on only with JADE_AI_MOCK=1 outside production", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(devMockEnabled({ NODE_ENV: "development" }, {})).toBe(false);
    expect(devMockEnabled({ NODE_ENV: "development" }, { JADE_AI_MOCK: "true" })).toBe(false);
    expect(devMockEnabled({ NODE_ENV: "development" }, { JADE_AI_MOCK: "1" })).toBe(true);
    expect(devMockEnabled({ NODE_ENV: "test" }, { JADE_AI_MOCK: "1" })).toBe(true);
    expect(devMockEnabled({ NODE_ENV: "production" }, { JADE_AI_MOCK: "1" })).toBe(false);
    err.mockRestore();
  });

  it("scripts tool calls from the user's words and repeats an asked call on yes", () => {
    const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
    const add = script([user("add Call the lawyer to uns")]).chunks[0] as { toolName: string; input: string };
    expect(add.toolName).toBe("create_task");
    expect(JSON.parse(add.input)).toEqual({ projectKey: "UNS", title: "Call the lawyer" });
    const asked = [
      user("delete UNS-4"),
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "delete_task", input: { refs: ["UNS-4"] } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "delete_task", output: { type: "json", value: { needsConfirmation: true, summary: "Delete UNS-4." } } }] },
    ];
    const ask = script(asked).chunks.map((c) => (c as { delta?: string }).delta ?? "").join("");
    expect(ask).toContain("Press Confirm");
    const again = script([...asked, { role: "assistant", content: [{ type: "text", text: "Delete UNS-4. Press Confirm." }] }, user("Confirmed. Go ahead.")]).chunks[0] as { toolName: string; input: string };
    expect(again.toolName).toBe("delete_task");
    expect(JSON.parse(again.input)).toEqual({ refs: ["UNS-4"], confirmed: true });
  });
});
