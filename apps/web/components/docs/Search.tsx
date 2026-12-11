"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { SearchIcon } from "@/components/Icons";
import { markMatch, searchDocs, type SearchablePage } from "@/lib/docs/search";
import s from "./docs.module.css";

/** The search dialog: type, move with the arrow keys, Enter to go. Esc or a click outside closes it. */
export function Search({ index, onClose }: { index: SearchablePage[]; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => searchDocs(index, q), [index, q]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    input.current?.focus();
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      prev?.focus?.();
    };
  }, []);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  return (
    <div className={s.searchLayer} role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={s.searchPanel} role="dialog" aria-modal="true" aria-label="Search the docs">
        <div className={s.searchField}>
          <SearchIcon size={17} strokeWidth={1.7} />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, hits.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && hits[active]) {
                e.preventDefault();
                go(hits[active]!.href);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Search the docs"
            aria-label="Search the docs"
            role="combobox"
            aria-expanded="true"
            aria-controls="docs-search-results"
            aria-activedescendant={hits[active] ? `docs-hit-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className={s.kbd}>Esc</kbd>
        </div>
        <ul ref={list} id="docs-search-results" className={s.hits} role="listbox" aria-label="Results">
          {hits.length === 0 && <li className={s.noHits}>Nothing matches “{q}”. Try a shorter word.</li>}
          {hits.map((h, i) => {
            const [a, m, b] = markMatch(h.title, q);
            return (
              <li
                key={`${h.href}-${i}`}
                id={`docs-hit-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === active}
                className={`${s.hit} ${i === active ? s.hitOn : ""}`}
                onMouseMove={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  go(h.href);
                }}
              >
                <span className={s.hitKind} aria-hidden="true">
                  {h.kind === "page" ? "Page" : "#"}
                </span>
                <span className={s.hitText}>
                  <span className={s.hitTitle}>
                    {a}
                    {m && <mark>{m}</mark>}
                    {b}
                  </span>
                  <span className={s.hitWhere}>{h.where}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <div className={s.searchFoot} aria-hidden="true">
          <span>
            <kbd className={s.kbd}>↑</kbd> <kbd className={s.kbd}>↓</kbd> to move
          </span>
          <span>
            <kbd className={s.kbd}>Enter</kbd> to open
          </span>
        </div>
      </div>
    </div>
  );
}
