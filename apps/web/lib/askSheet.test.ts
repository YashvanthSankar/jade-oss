import { describe, expect, it } from "vitest";
import { createAskSheet } from "./askSheet";

describe("the Ask sheet store", () => {
  it("show(x) opens with x as the draft", () => {
    const s = createAskSheet();
    s.getState().show("x");
    expect(s.getState()).toMatchObject({ open: true, draft: "x" });
  });

  it("show() keeps the draft already typed", () => {
    const s = createAskSheet();
    s.getState().setDraft("half a thought");
    s.getState().show();
    expect(s.getState()).toMatchObject({ open: true, draft: "half a thought" });
  });

  it("show(\"\") keeps a saved draft (⌘K's empty Ask, an outbox with nothing)", () => {
    const s = createAskSheet();
    s.getState().setDraft("saved");
    s.getState().show("");
    expect(s.getState()).toMatchObject({ open: true, draft: "saved" });
  });

  it("hide keeps the conversation: it clears nothing", () => {
    const s = createAskSheet();
    s.getState().show("plan my day");
    s.getState().send("what's late?");
    const before = s.getState();
    s.getState().hide();
    expect(s.getState()).toMatchObject({ open: false, draft: "plan my day", outbox: before.outbox });
  });

  it("toggle opens and closes; each open asks for focus", () => {
    const s = createAskSheet();
    s.getState().toggle();
    expect(s.getState().open).toBe(true);
    const f = s.getState().focus;
    s.getState().toggle();
    expect(s.getState().open).toBe(false);
    s.getState().toggle();
    expect(s.getState().focus).toBe(f + 1);
  });

  it("send opens and queues the message once", () => {
    const s = createAskSheet();
    s.getState().send("hi");
    const out = s.getState().outbox!;
    expect(s.getState().open).toBe(true);
    s.getState().takeOutbox(out.id + 1);
    expect(s.getState().outbox).toEqual(out);
    s.getState().takeOutbox(out.id);
    expect(s.getState().outbox).toBeNull();
  });
});
