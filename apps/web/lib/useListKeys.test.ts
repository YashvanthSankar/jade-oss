import { describe, expect, it, vi } from "vitest";
import { listKeyHandler } from "./useListKeys";

/** J/K list keys (redesign Task 5: the Inbox and Now). */

const key = (k: string, target: unknown = { tagName: "BODY" }, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, target, metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, preventDefault: vi.fn(), ...mods }) as unknown as KeyboardEvent;

function setup(items = ["a", "b", "c"]) {
  let index = 0;
  const onOpen = vi.fn();
  const onArchive = vi.fn();
  const onEscape = vi.fn();
  const handle = listKeyHandler(
    () => ({ items, index }),
    (i) => (index = i),
    { onOpen, onArchive, onEscape },
  );
  return { handle, onOpen, onArchive, onEscape, at: () => index };
}

describe("listKeyHandler", () => {
  it("J moves down and stops at the end; K moves up and stops at the top; arrows do the same", () => {
    const s = setup();
    s.handle(key("j"));
    expect(s.at()).toBe(1);
    s.handle(key("j"));
    s.handle(key("j"));
    s.handle(key("ArrowDown"));
    expect(s.at()).toBe(2);
    s.handle(key("k"));
    expect(s.at()).toBe(1);
    s.handle(key("ArrowUp"));
    s.handle(key("k"));
    expect(s.at()).toBe(0);
  });

  it("Enter opens the selected item; E archives it; Esc calls onEscape", () => {
    const s = setup();
    s.handle(key("j"));
    s.handle(key("Enter"));
    expect(s.onOpen).toHaveBeenCalledWith("b");
    s.handle(key("e"));
    expect(s.onArchive).toHaveBeenCalledWith("b");
    s.handle(key("Escape"));
    expect(s.onEscape).toHaveBeenCalled();
  });

  it("does nothing while typing in a field, or with ⌘/Ctrl/Alt held", () => {
    const s = setup();
    s.handle(key("j", { tagName: "TEXTAREA", isContentEditable: false }));
    s.handle(key("k", { tagName: "INPUT", type: "text" }));
    s.handle(key("Enter", { tagName: "DIV", isContentEditable: true }));
    s.handle(key("j", {}, { metaKey: true }));
    s.handle(key("Enter", {}, { ctrlKey: true }));
    expect(s.at()).toBe(0);
    expect(s.onOpen).not.toHaveBeenCalled();
  });

  it("an empty list ignores every key", () => {
    const s = setup([]);
    s.handle(key("j"));
    s.handle(key("Enter"));
    expect(s.onOpen).not.toHaveBeenCalled();
  });
});

describe("listKeyHandler during a G sequence", () => {
  it("stands back: G then A or J belongs to the Shell's go-to, not to the list", async () => {
    const { noteSequenceStart } = await import("./shortcuts");
    const s = setup();
    noteSequenceStart();
    s.handle(key("j"));
    s.handle(key("Enter"));
    s.handle(key("e"));
    expect(s.at()).toBe(0);
    expect(s.onOpen).not.toHaveBeenCalled();
    expect(s.onArchive).not.toHaveBeenCalled();
    noteSequenceStart(0);
    s.handle(key("j"));
    expect(s.at()).toBe(1);
  });
});
