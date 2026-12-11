"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Section entrances (Task 29, from the approved page): every [data-rise] element, and the handoff relay, gets `.in` once
 * it scrolls into view. The hidden start state applies only with script and motion allowed (site.css), so content is
 * there without either. Runs again after each client-side navigation between the site's pages.
 */
export function Reveal() {
  const pathname = usePathname();
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>(".site [data-rise]:not(.in), .site .relay:not(.in)")];
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const el of els) el.classList.add("in");
      return;
    }
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          if (!e.isIntersecting) continue;
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  }, [pathname]);
  return null;
}
