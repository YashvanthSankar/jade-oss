import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { CONFIRM_FOLLOW_UP, chatItems, chatProblem, confirmState, forgetChatState, messageText, modelLabel } from "./chat";
import { createConfirmFlow } from "./confirmFlow";
import { createReceipts, initialReceipt } from "./receipts";

const receipt = (groupId: string, extra: Record<string, unknown> = {}) => ({ groupId, summary: `Created UNS-4 “Courier API key”`, entities: [{ type: "task", id: "t4", ref: "UNS-4" }], ...extra });
const ask = (key: string) => ({ needsConfirmation: true, confirmationKey: key, summary: "Delete UNS-2.", message: "…" });
const tool = (name: string, state: string, output?: unknown, id = `c-${name}-${state}`) => ({ type: `tool-${name}`, toolCallId: id, state, input: {}, output });
const msg = (id: string, role: "user" | "assistant", parts: unknown[]): UIMessage => ({ id, role, parts: parts as UIMessage["parts"] });
const user = (id: string, text: string) => msg(id, "user", [{ type: "text", text }]);

describe("chatItems: what a streamed reply renders as", () => {
  it("text, a receipt for every write, a confirmation card, a working line while a tool runs; read results stay hidden", () => {
    const m = msg("a1", "assistant", [
      { type: "step-start" },
      tool("search_tasks", "output-available", { total: 1, tasks: [] }),
      tool("create_task", "output-available", receipt("g1")),
      tool("delete_task", "output-available", ask("k1")),
      tool("update_task", "input-available"),
      tool("undo_change", "output-available", { conflicts: [{ field: "title" }], message: "…" }),
      tool("get_task", "output-error"),
      { type: "text", text: "Done. " },
      { type: "text", text: "  " },
    ]);
    expect(chatItems(m).map((i) => i.kind)).toEqual(["receipt", "confirm", "working", "note", "note", "text"]);
    const items = chatItems(m);
    expect(items[0]).toMatchObject({ kind: "receipt", receipt: { groupId: "g1" } });
    expect(items[1]).toMatchObject({ kind: "confirm", callId: "c-delete_task-output-available", confirmationKey: "k1", summary: "Delete UNS-2.", tool: "delete_task" });
    expect(items[2]).toMatchObject({ kind: "working", label: "Updating" });
  });
  it("a tool error output like {error, message} renders nothing (the model explains it)", () => {
    expect(chatItems(msg("a", "assistant", [tool("create_task", "output-available", { error: "not_found", message: "No project X" })]))).toEqual([]);
  });
});

describe("confirmation card state (each card is its own tool call)", () => {
  const card = (id: string, callId: string, key = "k1") => msg(id, "assistant", [tool("delete_task", "output-available", ask(key), callId)]);
  const ran = (id: string, key = "k1") => msg(id, "assistant", [tool("delete_task", "output-available", receipt(`g-${id}`, { confirmedKey: key }))]);

  it("open → confirming → confirmed → done once a receipt with its key comes after it", () => {
    const asked = card("a1", "c1");
    expect(confirmState("k1", 0, [asked], undefined)).toBe("open");
    expect(confirmState("k1", 0, [asked], "confirming")).toBe("confirming");
    const follow = user("u2", CONFIRM_FOLLOW_UP);
    expect(confirmState("k1", 0, [asked, follow], "confirmed")).toBe("confirmed");
    expect(confirmState("k1", 0, [asked, follow, ran("a3")], "confirmed")).toBe("done");
    expect(confirmState("k1", 0, [asked, follow, ran("a3")], undefined)).toBe("done");
  });

  it("a receipt BEFORE a card doesn't make it done: the same call asked again (after an undo) is live", () => {
    const msgs = [card("a1", "c1"), user("u2", CONFIRM_FOLLOW_UP), ran("a3"), user("u4", "delete it again"), card("a5", "c5")];
    expect(confirmState("k1", 0, msgs, undefined)).toBe("done");
    expect(confirmState("k1", 4, msgs, undefined)).toBe("open");
  });

  it("when the call is asked twice, the receipt belongs to the newer card; the older one is stale", () => {
    const msgs = [card("a0", "c0"), user("u1", "yes"), card("a2", "c2"), user("u3", CONFIRM_FOLLOW_UP), ran("a4")];
    expect(confirmState("k1", 0, msgs, undefined)).toBe("stale");
    expect(confirmState("k1", 2, msgs, undefined)).toBe("done");
  });

  it("cancelled stays cancelled; a card the conversation moved past (and nobody confirmed) is stale", () => {
    const asked = card("a1", "c1");
    expect(confirmState("k1", 0, [asked], "cancelled")).toBe("cancelled");
    expect(confirmState("k1", 0, [asked, user("u2", "yes")], undefined)).toBe("stale");
  });
});

describe("the Confirm / Cancel flow (Ruling 29)", () => {
  const storage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };

  it("Confirm records the agreement on the server FIRST, then sends the follow-up", async () => {
    const order: string[] = [];
    let release!: () => void;
    const flow = createConfirmFlow({
      confirmChat: (key) => {
        order.push(`confirm:${key}`);
        return new Promise<void>((r) => (release = r));
      },
      send: (t) => order.push(`send:${t}`),
      storage: storage(),
    });
    const p = flow.confirm("c1", "k1");
    expect(flow.get("c1")).toBe("confirming");
    await flow.confirm("c1", "k1"); // a second click while in flight does nothing
    expect(order).toEqual(["confirm:k1"]);
    release();
    await p;
    expect(order).toEqual(["confirm:k1", `send:${CONFIRM_FOLLOW_UP}`]);
    expect(flow.get("c1")).toBe("confirmed");
    // Another card for the very same call is a fresh card.
    expect(flow.get("c9")).toBeUndefined();
  });

  it("a 404 (the turn isn't saved yet) sends nothing, says try again, and keeps the buttons; a retry works", async () => {
    const send = vi.fn();
    let fail = true;
    const flow = createConfirmFlow({ confirmChat: async () => (fail ? Promise.reject(new ApiError(404, "not_found")) : undefined), send, storage: null });
    await flow.confirm("c1", "k1");
    expect(send).not.toHaveBeenCalled();
    expect(flow.get("c1")).toBe("failed");
    expect(flow.error("c1")).toBe("Not ready yet. Try again in a moment.");
    expect(confirmState("k1", 0, [msg("a", "assistant", [tool("delete_task", "output-available", ask("k1"), "c1")])], flow.get("c1"))).toBe("failed");
    // The model asks again for the same call: the new card is live, untouched by the failed one.
    expect(flow.get("c2")).toBeUndefined();
    fail = false;
    await flow.confirm("c1", "k1");
    expect(send).toHaveBeenCalledTimes(1);
    expect(flow.error("c1")).toBeNull();
  });

  it("Cancel changes nothing on the server, sends nothing, and is remembered across a reload", async () => {
    const st = storage();
    const confirmChat = vi.fn();
    const send = vi.fn();
    createConfirmFlow({ confirmChat, send, storage: st }).cancel("c1");
    expect(confirmChat).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect([...st.m.keys()]).toEqual(["jade:confirm:c1"]);
    const again = createConfirmFlow({ confirmChat, send, storage: st });
    expect(again.get("c1")).toBe("cancelled");
    // The same call asked again later is a new card with live buttons.
    expect(again.get("c7")).toBeUndefined();
    expect(confirmState("k1", 2, [user("u0", "delete it"), msg("a1", "assistant", [tool("delete_task", "output-available", ask("k1"), "c1")]), msg("a2", "assistant", [tool("delete_task", "output-available", ask("k1"), "c7")])], again.get("c7"))).toBe("open");
    await again.confirm("c1", "k1"); // still allowed to change one's mind
    expect(confirmChat).toHaveBeenCalledWith("k1");
  });
});

describe("receipt Undo / Redo", () => {
  it("Undo undoes the receipt's group; Redo undoes the undo's group; and on again", async () => {
    const calls: [string, boolean][] = [];
    let n = 0;
    const r = createReceipts({ undoGroup: async (g, force = false) => (calls.push([g, force]), { ok: true, groupId: `u${++n}` }), storage: null });
    expect(r.peek("g1")).toBeUndefined();
    expect(r.get("g1")).toEqual(initialReceipt("g1"));
    await r.toggle("g1");
    expect(r.get("g1")).toMatchObject({ phase: "undone", current: "u1", busy: false });
    await r.toggle("g1");
    expect(r.get("g1")).toMatchObject({ phase: "applied", current: "u2" });
    expect(calls).toEqual([
      ["g1", false],
      ["u1", false],
    ]);
  });

  it("a conflict offers Keep current (nothing changes) or Restore (force)", async () => {
    let conflict = true;
    const calls: [string, boolean][] = [];
    const r = createReceipts({
      undoGroup: async (g, force = false) => {
        calls.push([g, force]);
        return conflict && !force ? { ok: false, conflicts: [{ entityId: "t", field: "title", current: "x", expected: "y" }] } : { ok: true, groupId: "u1" };
      },
      storage: null,
    });
    await r.toggle("g1");
    expect(r.get("g1")).toMatchObject({ phase: "applied", conflict: true });
    r.keep("g1");
    expect(r.get("g1")).toMatchObject({ phase: "applied", conflict: false });
    await r.toggle("g1");
    await r.toggle("g1", true);
    expect(r.get("g1")).toMatchObject({ phase: "undone", conflict: false, current: "u1" });
    expect(calls.at(-1)).toEqual(["g1", true]);
    conflict = false;
  });

  it("ignores clicks while one is in flight; errors say what happened; already undone is final", async () => {
    let resolve!: (v: { ok: true; groupId: string }) => void;
    const undo = vi.fn(() => new Promise<{ ok: true; groupId: string }>((res) => (resolve = res)));
    const r = createReceipts({ undoGroup: undo, storage: null });
    const p = r.toggle("g1");
    await r.toggle("g1");
    expect(undo).toHaveBeenCalledTimes(1);
    resolve({ ok: true, groupId: "u1" });
    await p;

    const offline = createReceipts({ undoGroup: async () => Promise.reject(new ApiError(0, "network")), storage: null });
    await offline.toggle("g2");
    expect(offline.get("g2")).toMatchObject({ phase: "applied", error: "Couldn't reach Jade. Try again.", busy: false });

    const done = createReceipts({ undoGroup: async () => Promise.reject(new ApiError(409, "already_undone")), storage: null });
    await done.toggle("g3");
    expect(done.get("g3")).toMatchObject({ final: true, error: "Already undone." });
  });

  it("remembers where a receipt ended up across a reload", async () => {
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    const r = createReceipts({ undoGroup: async () => ({ ok: true, groupId: "u1" }), storage });
    await r.toggle("g1");
    const later = createReceipts({ undoGroup: async () => ({ ok: true, groupId: "u2" }), storage });
    expect(later.peek("g1")).toMatchObject({ phase: "undone", current: "u1" });
    expect(later.peek("g2")).toBeUndefined();
  });
});

describe("forgetting this browser's chat state (Clear, log out)", () => {
  it("removes jade:confirm:* and jade:receipt:* and nothing else", () => {
    const m = new Map([
      ["jade:confirm:c1", "cancelled"],
      ["jade:receipt:g1", "{}"],
      ["jade-theme", "dark"],
      ["jade:view:today", "board"],
    ]);
    const storage = {
      get length() {
        return m.size;
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      removeItem: (k: string) => void m.delete(k),
    };
    forgetChatState(storage);
    expect([...m.keys()]).toEqual(["jade-theme", "jade:view:today"]);
    expect(() => forgetChatState(null)).not.toThrow();
  });
});

describe("labels and problems", () => {
  it("model label", () => {
    expect(modelLabel(null)).toBe("");
    expect(modelLabel({ provider: null, model: null, hasKey: false })).toBe("No AI key");
    expect(modelLabel({ provider: "anthropic", model: "claude-sonnet-5-5", hasKey: true })).toBe("Sonnet 5.5 · your key");
    expect(modelLabel({ provider: "openai", model: "gpt-5", hasKey: true })).toBe("gpt-5 · your key");
  });
  it("chat problems: no key, rate limit, signed out, offline, and the server's clean stream text", () => {
    const status = (code: number) => Object.assign(new Error("x"), { statusCode: code });
    expect(chatProblem(undefined)).toBeNull();
    expect(chatProblem(status(409))!.kind).toBe("no_key");
    expect(chatProblem(status(429))!.kind).toBe("rate");
    expect(chatProblem(status(401))!.kind).toBe("signed_out");
    expect(chatProblem(new TypeError("Failed to fetch"))!.text).toMatch(/connection/);
    expect(chatProblem(new Error("Your Anthropic key was rejected. The owner can update it in Settings."))!.text).toBe("Your Anthropic key was rejected. The owner can update it in Settings.");
  });
  it("message text", () => {
    expect(messageText(user("u", "hello"))).toBe("hello");
    expect(messageText(undefined)).toBe("");
  });
});
