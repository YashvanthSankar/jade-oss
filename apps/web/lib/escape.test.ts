import { describe, expect, it } from "vitest";
import { ESC_RANK, handleEscape, registerLayer, setEscapeBlocked } from "./escape";

const esc = (prevented = false) => {
  const e = { key: "Escape", defaultPrevented: prevented, preventDefault() {} };
  return e;
};

describe("Esc closes only the topmost layer", () => {
  it("in the order menu, drawer, Ask sheet, phone sidebar", () => {
    const closed: string[] = [];
    const off = [
      registerLayer(ESC_RANK.sidebar, () => closed.push("sidebar")),
      registerLayer(ESC_RANK.menu, () => closed.push("menu")),
      registerLayer(ESC_RANK.ask, () => closed.push("ask")),
      registerLayer(ESC_RANK.drawer, () => closed.push("drawer")),
    ];
    expect(handleEscape(esc())).toBe(true);
    expect(closed).toEqual(["menu"]);
    off[1]!();
    handleEscape(esc());
    expect(closed).toEqual(["menu", "drawer"]);
    off[3]!();
    handleEscape(esc());
    off[2]!();
    handleEscape(esc());
    off[0]!();
    expect(closed).toEqual(["menu", "drawer", "ask", "sidebar"]);
    expect(handleEscape(esc())).toBe(false);
  });

  it("a field that used Esc (preventDefault) closes nothing", () => {
    let n = 0;
    const off = registerLayer(ESC_RANK.ask, () => n++);
    expect(handleEscape(esc(true))).toBe(false);
    expect(n).toBe(0);
    off();
  });

  it("among equals the last opened wins; a drag blocks Esc", () => {
    const closed: string[] = [];
    const a = registerLayer(ESC_RANK.menu, () => closed.push("a"));
    const b = registerLayer(ESC_RANK.menu, () => closed.push("b"));
    handleEscape(esc());
    expect(closed).toEqual(["b"]);
    setEscapeBlocked(() => true);
    expect(handleEscape(esc())).toBe(false);
    setEscapeBlocked(() => false);
    a();
    b();
  });
});
