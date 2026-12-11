"use client";

import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion, springEasing, SPRINGS } from "./motion";

const GLIDE = springEasing(SPRINGS.ui);

/** The vertical translate an element is drawn with right now (a glide in flight), px. */
function currentShift(el: HTMLElement): number {
  const t = getComputedStyle(el).transform;
  return !t || t === "none" ? 0 : new DOMMatrixReadOnly(t).m42;
}

/**
 * Layout glides (FLIP) for a list: after every commit, each `[data-flip]` element inside the returned
 * ref that moved since the last commit is drawn at its old place and springs to its new one. Transform
 * only, on the compositor (Web Animations), and it never holds the change back: the DOM is already in
 * its new order when the glide starts. Rows that come or go simply appear or leave; their siblings glide.
 * Off with reduced motion.
 */
export function useFlip<T extends HTMLElement>() {
  const root = useRef<T>(null);
  /** Each element's layout position (without any glide) at the last commit, relative to the root. */
  const last = useRef(new WeakMap<Element, number>());
  const running = useRef(new Map<Element, Animation>());

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const items = [...el.querySelectorAll<HTMLElement>("[data-flip]")];
    const reduced = prefersReducedMotion();
    // Read everything first, then start the glides: interleaving reads with new animations would make
    // the browser lay the page out again for every row.
    const base = el.getBoundingClientRect().top;
    const next = new WeakMap<Element, number>();
    const moves: { item: HTMLElement; delta: number }[] = [];
    for (const item of items) {
      const shift = running.current.has(item) ? currentShift(item) : 0;
      const top = item.getBoundingClientRect().top - shift - base;
      next.set(item, top);
      const was = last.current.get(item);
      if (was === undefined || reduced) continue;
      // Where it is drawn now (its old place plus any glide in flight) relative to where it now belongs.
      const delta = was + shift - top;
      if (Math.abs(delta) >= 0.5) moves.push({ item, delta });
    }
    for (const { item, delta } of moves) {
      if (typeof item.animate !== "function") continue;
      running.current.get(item)?.cancel();
      const anim = item.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], { duration: GLIDE.duration, easing: GLIDE.easing });
      running.current.set(item, anim);
      anim.onfinish = anim.oncancel = () => {
        if (running.current.get(item) === anim) running.current.delete(item);
      };
    }
    last.current = next;
  });

  return root;
}
