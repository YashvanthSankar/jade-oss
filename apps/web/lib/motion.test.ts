import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimsSwipe,
  DISMISS_SHARE,
  FLING_VELOCITY,
  motionVariants,
  rubberBand,
  shouldDismiss,
  springAt,
  springDuration,
  springEasing,
  SPRINGS,
  swipeOffset,
  TRAVEL_KEYS,
  type Variants,
} from "./motion";

const travel = (v: Variants) =>
  [v.initial, v.animate, v.exit].flatMap((t) => Object.keys(t).filter((k) => (TRAVEL_KEYS as readonly string[]).includes(k)));

describe("springs", () => {
  it("start at 0 and settle at 1", () => {
    for (const s of Object.values(SPRINGS)) {
      expect(springAt(s, 0)).toBeCloseTo(0, 6);
      expect(springAt(s, springDuration(s) / 1000)).toBeCloseTo(1, 2);
    }
  });

  it("are iOS-restrained: UI springs barely overshoot, sheets not at all, the tick slightly", () => {
    const peak = (s: (typeof SPRINGS)[keyof typeof SPRINGS]) => Math.max(...Array.from({ length: 1000 }, (_, i) => springAt(s, i / 1000)));
    expect(peak(SPRINGS.sheet)).toBeLessThanOrEqual(1.0001); // critically damped, like UIKit sheets
    expect(peak(SPRINGS.ui)).toBeLessThan(1.01);
    expect(peak(SPRINGS.pop)).toBeGreaterThan(1.03); // a visible but slight overshoot
    expect(peak(SPRINGS.pop)).toBeLessThan(1.12);
    for (const s of Object.values(SPRINGS)) expect(springDuration(s)).toBeLessThanOrEqual(600);
  });

  it("become CSS linear() easings that start at 0 and end at 1", () => {
    const { easing, duration } = springEasing(SPRINGS.ui);
    expect(easing).toMatch(/^linear\(0, .*, 1\)$/);
    expect(duration).toBe(springDuration(SPRINGS.ui));
  });

  it("globals.css carries exactly these curves (regenerate the tokens if a spring changes)", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
    for (const [name, s] of Object.entries(SPRINGS)) {
      const { easing, duration } = springEasing(s);
      expect(css).toContain(`--spring-${name}:${easing};`);
      expect(css).toContain(`--spring-${name}-dur:${duration}ms;`);
    }
  });
});

describe("variants", () => {
  it("move things on the springs with motion on", () => {
    const v = motionVariants(false);
    expect(travel(v.dialog)).toContain("scale");
    expect(travel(v.drawerSide)).toContain("x");
    expect(travel(v.drawerUp)).toContain("y");
  });

  it("with reduced motion, nothing travels or scales: fades only", () => {
    const v = motionVariants(true);
    for (const variants of Object.values(v)) {
      expect(travel(variants)).toEqual([]);
      expect(variants.initial).toEqual({ opacity: 0 });
    }
  });
});

describe("swipe to dismiss", () => {
  const size = 800;
  it("closes past a third of the sheet, or on a fling", () => {
    expect(shouldDismiss({ offset: size * DISMISS_SHARE, velocity: 0, size })).toBe(true);
    expect(shouldDismiss({ offset: size * DISMISS_SHARE - 1, velocity: 0, size })).toBe(false);
    expect(shouldDismiss({ offset: 40, velocity: FLING_VELOCITY, size })).toBe(true);
    expect(shouldDismiss({ offset: 40, velocity: FLING_VELOCITY - 1, size })).toBe(false);
  });

  it("springs back on a tiny flick, a fling back, or a drag the wrong way", () => {
    expect(shouldDismiss({ offset: 6, velocity: 2000, size })).toBe(false);
    expect(shouldDismiss({ offset: size * 0.6, velocity: -FLING_VELOCITY, size })).toBe(false);
    expect(shouldDismiss({ offset: -50, velocity: 3000, size })).toBe(false);
    expect(shouldDismiss({ offset: 0, velocity: 0, size })).toBe(false);
  });

  it("reads direction per sheet and claims only swipes along it", () => {
    expect(swipeOffset("left", -30, 2)).toBe(30);
    expect(swipeOffset("down", 4, 30)).toBe(30);
    expect(swipeOffset("right", 30, 0)).toBe(30);
    expect(claimsSwipe("left", -4, 1)).toBeNull(); // too short to tell
    expect(claimsSwipe("left", -30, 5)).toBe(true);
    expect(claimsSwipe("left", 30, 5)).toBe(false); // the wrong way
    expect(claimsSwipe("left", -12, 30)).toBe(false); // a scroll
    expect(claimsSwipe("down", 3, 25)).toBe(true);
    expect(claimsSwipe("down", 25, 12)).toBe(false);
  });

  it("resists past the open position", () => {
    expect(rubberBand(120)).toBe(120);
    expect(rubberBand(-30)).toBe(-10);
    expect(rubberBand(-300)).toBe(-24);
  });
});
