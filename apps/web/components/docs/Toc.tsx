"use client";

import { useEffect, useState } from "react";
import s from "./docs.module.css";

/** "On this page": the page's h2 and h3 headings; the one you are reading is marked as you scroll. */
export function Toc({ items }: { items: { id: string; text: string; depth: number }[] }) {
  const [active, setActive] = useState<string | null>(items[0]?.id ?? null);

  useEffect(() => {
    if (!items.length) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      let current = items[0]!.id;
      for (const it of items) {
        const el = document.getElementById(it.id);
        if (el && el.getBoundingClientRect().top <= 120) current = it.id;
      }
      // At the very bottom, the last heading is the one being read.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = items[items.length - 1]!.id;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [items]);

  if (!items.length) return null;
  return (
    <nav className={s.toc} aria-label="On this page">
      <div className={s.tocLabel}>On this page</div>
      <ul>
        {items.map((it) => (
          <li key={it.id} className={`${it.depth === 3 ? s.tocSub : ""} ${/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(it.text) ? s.tocCode : ""}`}>
            <a href={`#${it.id}`} className={active === it.id ? s.tocOn : undefined} aria-current={active === it.id ? "location" : undefined}>
              {it.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
