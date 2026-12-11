"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { GITHUB_URL, primaryAction, PRODUCTS, signInHref } from "@/lib/site/links";

const GitHubMark = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);

const Chevron = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 4.5 6 8l3.5-3.5" />
  </svg>
);

/**
 * The Product menu (Task 29): a disclosure, not an ARIA menu. It opens when a mouse hovers it, when the button gets
 * keyboard focus, and on Enter, Space or ↓; the arrow keys move through the four pages; Escape closes it and returns
 * focus to the button; it closes when focus or the pointer leaves it.
 */
function ProductMenu({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointer = useRef<string>("mouse");
  const id = useId();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => () => void (leave.current && clearTimeout(leave.current)), []);

  const items = () => [...(wrap.current?.querySelectorAll<HTMLAnchorElement>(".pm__item") ?? [])];
  const focusItem = (i: number) => {
    const list = items();
    list[(i + list.length) % list.length]?.focus();
  };

  return (
    <div
      ref={wrap}
      className="pm"
      data-open={open ? "1" : "0"}
      onPointerEnter={(e) => {
        lastPointer.current = e.pointerType;
        if (e.pointerType !== "mouse") return;
        if (leave.current) clearTimeout(leave.current);
        setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        leave.current = setTimeout(() => {
          if (!wrap.current?.contains(document.activeElement)) setOpen(false);
        }, 160);
      }}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          setOpen(false);
          btn.current?.focus();
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
        e.preventDefault();
        const list = items();
        const at = list.indexOf(document.activeElement as HTMLAnchorElement);
        if (!open) setOpen(true);
        // the panel renders before the next frame when it was closed
        requestAnimationFrame(() => {
          if (e.key === "Home") focusItem(0);
          else if (e.key === "End") focusItem(-1);
          else if (at < 0) focusItem(e.key === "ArrowUp" ? -1 : 0);
          else focusItem(at + (e.key === "ArrowDown" ? 1 : -1));
        });
      }}
    >
      <button
        ref={btn}
        type="button"
        className="pm__btn"
        aria-expanded={open}
        aria-controls={id}
        onPointerDown={(e) => (lastPointer.current = e.pointerType)}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setOpen(true);
        }}
        onClick={(e) => {
          if (e.detail === 0) {
            // Enter or Space: open, or step into the open panel
            if (open) focusItem(0);
            else setOpen(true);
          } else if (lastPointer.current === "mouse") setOpen(true);
          else setOpen((o) => !o);
        }}
      >
        Product
        <Chevron />
      </button>
      <ul className="pm__panel" id={id} hidden={!open}>
        {PRODUCTS.map((p) => (
          <li key={p.href}>
            <Link className="pm__item" href={p.href} aria-current={pathname === p.href ? "page" : undefined} onClick={() => setOpen(false)}>
              <span className="pm__num" aria-hidden="true">
                {p.num}
              </span>
              <span className="pm__name">{p.label}</span>
              <span className="pm__pain">{p.pain}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The phones' menu: every link of the header, as one list. */
function PhoneMenu({ hosted, pathname }: { hosted: boolean; pathname: string }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("keydown", onKey);
    addEventListener("pointerdown", onDown);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("pointerdown", onDown);
    };
  }, [open]);
  return (
    <>
      <button ref={btn} type="button" className="bar__menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {open ? "Close" : "Menu"}
      </button>
      <nav ref={panel} className="mnav" id={id} aria-label="Menu" hidden={!open}>
        <span className="mnav__h">Product</span>
        <ul>
          {PRODUCTS.map((p) => (
            <li key={p.href}>
              <Link href={p.href} aria-current={pathname === p.href ? "page" : undefined}>
                <span className="pm__num" aria-hidden="true">
                  {p.num}
                </span>
                {p.label}
              </Link>
            </li>
          ))}
        </ul>
        <ul className="mnav__rest">
          <li>
            <Link href="/pricing">Pricing</Link>
          </li>
          <li>
            <Link href="/docs">Docs</Link>
          </li>
          <li>
            <Link href="/security">Security</Link>
          </li>
          <li>
            <a href={GITHUB_URL} rel="noopener">
              <GitHubMark />
              GitHub
            </a>
          </li>
          <li>
            <a href={signInHref(hosted)}>Sign in</a>
          </li>
        </ul>
      </nav>
    </>
  );
}

/** A hairline under the header once the page has scrolled (a class flip on a passive listener; nothing animates but colour). */
function useScrolled() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const f = () => setOn(scrollY > 8);
    f();
    addEventListener("scroll", f, { passive: true });
    return () => removeEventListener("scroll", f);
  }, []);
  return on;
}

/** The marketing site's header (Task 29; redesign Task 9), on every page of the (site) group: sticky, on the ground. */
export function SiteHeader({ hosted }: { hosted: boolean }) {
  const pathname = usePathname() ?? "/";
  const action = primaryAction(hosted);
  const here = (href: string) => (pathname === href ? "page" : undefined);
  const scrolled = useScrolled();
  return (
    <header className={`bar${scrolled ? " scrolled" : ""}`}>
      <div className="frame bar__in">
        <Link className="word" href="/" aria-label="Jade home">
          <Mark size={20} />
          <span>Jade</span>
        </Link>
        <nav className="bar__links" aria-label="Main">
          <ProductMenu pathname={pathname} />
          <Link href="/pricing" aria-current={here("/pricing")}>
            Pricing
          </Link>
          <Link href="/docs" aria-current={pathname === "/docs" || pathname.startsWith("/docs/") ? "page" : undefined}>
            Docs
          </Link>
          <Link href="/security" aria-current={here("/security")}>
            Security
          </Link>
        </nav>
        <PhoneMenu hosted={hosted} pathname={pathname} />
        <a className="bar__gh" href={GITHUB_URL} rel="noopener">
          <GitHubMark />
          GitHub
        </a>
        <a className="btn ghost bar__in-link" href={signInHref(hosted)}>
          Sign in
        </a>
        <a className="btn primary bar__cta" href={action.href}>
          {action.label}
        </a>
      </div>
    </header>
  );
}
