"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { CloseIcon, MenuIcon, SearchIcon } from "@/components/Icons";
import { Mark } from "@/components/Mark";
import type { SearchEntry } from "@/lib/docs/content";
import s from "./docs.module.css";
import { Search } from "./Search";

export interface NavSection {
  section: string;
  pages: { slug: string; href: string; label: string }[];
}

function SideNav({ nav, onNavigate }: { nav: NavSection[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Docs" className={s.navInner}>
      {nav.map((g) => (
        <div key={g.section} className={s.navGroup}>
          <div className={s.navLabel}>{g.section}</div>
          <ul>
            {g.pages.map((p) => {
              const active = pathname === p.href;
              return (
                <li key={p.slug}>
                  <Link href={p.href} className={`${s.navLink} ${active ? s.navActive : ""}`} aria-current={active ? "page" : undefined} onClick={onNavigate}>
                    {p.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className={s.navGroup}>
        <div className={s.navLabel}>For agents</div>
        <ul>
          <li>
            <a className={s.navLink} href="/llms.txt">
              llms.txt
            </a>
          </li>
          <li>
            <a className={s.navLink} href="/llms-full.txt">
              llms-full.txt
            </a>
          </li>
          <li>
            <a className={s.navLink} href="/openapi.json">
              openapi.json
            </a>
          </li>
        </ul>
      </div>
    </nav>
  );
}

/**
 * The docs' frame (Task 20, restyled into the site in Task 30). The site's header and footer come from the (site)
 * layout; this adds the docs nav (a sheet on phones), a search button and the search dialog (⌘K or /).
 */
export function DocsChrome({ nav, index, children }: { nav: NavSection[]; index: SearchEntry[]; children: ReactNode }) {
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const pathname = usePathname();
  const openSearch = useCallback(() => {
    setMenu(false);
    setSearch(true);
  }, []);

  // Close the phone menu on navigation.
  useEffect(() => setMenu(false), [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((v) => !v);
        setMenu(false);
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openSearch();
      } else if (e.key === "Escape") {
        setMenu(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openSearch]);

  const here = nav.flatMap((g) => g.pages).find((p) => p.href === pathname);

  return (
    <div className={s.docs} data-docs="">
      {/* phones: the docs' own bar under the site header (contents and search) */}
      <div className={s.bar}>
        <button type="button" className={s.menuBtn} onClick={() => setMenu(true)} aria-label="Open the docs menu" aria-expanded={menu}>
          <MenuIcon size={18} />
          <span className={s.menuText}>
            <span className={s.menuDocs}>Docs</span>
            {here && <span className={s.menuHere}>{here.label}</span>}
          </span>
        </button>
        <button type="button" className={s.iconBtn} onClick={openSearch} aria-label="Search">
          <SearchIcon size={17} strokeWidth={1.7} />
        </button>
      </div>

      <div className={s.frame}>
        <aside className={s.side}>
          <button type="button" className={s.searchBtn} onClick={openSearch} aria-label="Search the docs" data-testid="docs-search">
            <SearchIcon size={15} strokeWidth={1.7} />
            <span className={s.searchText}>Search docs</span>
            <kbd className={s.kbd}>⌘K</kbd>
          </button>
          <SideNav nav={nav} />
        </aside>
        <div id="content" className={s.main}>
          {children}
        </div>
      </div>

      <div className={`${s.scrim} ${menu ? s.scrimOn : ""}`} onClick={() => setMenu(false)} aria-hidden="true" />
      <div className={`${s.sheet} ${menu ? s.sheetOn : ""}`} role="dialog" aria-modal="true" aria-label="Docs menu" inert={!menu}>
        <div className={s.sheetHead}>
          <Link href="/docs" className={s.brand} onClick={() => setMenu(false)}>
            <Mark size={18} />
            Jade <span className={s.brandDocs}>Docs</span>
          </Link>
          <button type="button" className={s.iconBtn} onClick={() => setMenu(false)} aria-label="Close the docs menu">
            <CloseIcon size={17} />
          </button>
        </div>
        <SideNav nav={nav} onNavigate={() => setMenu(false)} />
      </div>

      {search && <Search index={index} onClose={() => setSearch(false)} />}
    </div>
  );
}
