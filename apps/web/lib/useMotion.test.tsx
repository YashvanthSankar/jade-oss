import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TRAVEL_KEYS } from "./motion";

const reduced = vi.hoisted(() => ({ value: false as boolean | null }));
vi.mock("motion/react", () => ({ useReducedMotion: () => reduced.value }));

const { useMotionVariants } = await import("./useMotion");

/** Renders a probe that reports what the hook returned. */
function variantsWith(pref: boolean | null) {
  reduced.value = pref;
  let out: ReturnType<typeof useMotionVariants> | undefined;
  function Probe() {
    out = useMotionVariants();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out!;
}

const travelKeys = (v: ReturnType<typeof useMotionVariants>) =>
  Object.values(v).flatMap((x) => [x.initial, x.animate, x.exit].flatMap((t) => Object.keys(t).filter((k) => (TRAVEL_KEYS as readonly string[]).includes(k))));

describe("useMotionVariants", () => {
  it("returns the no-travel variants when the person prefers reduced motion", () => {
    const v = variantsWith(true);
    expect(travelKeys(v)).toEqual([]);
    expect(v.drawerSide.initial).toEqual({ opacity: 0 });
    expect(v.dialog.animate).toMatchObject({ opacity: 1 });
  });

  it("returns the spring variants otherwise (and before the preference is known)", () => {
    expect(travelKeys(variantsWith(false))).toContain("x");
    expect(variantsWith(null).drawerSide.initial).toEqual({ x: "104%" });
  });
});
