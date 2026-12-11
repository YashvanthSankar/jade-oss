"use client";

import { MotionConfig, preloadFeatures } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, ViewTransition } from "react";
import { ESC_RANK, setEscapeBlocked, useEscapeLayer } from "@/lib/escape";
import { useMediaQuery } from "@/lib/useMotion";
import { BOTTOM_SHEET_QUERY } from "./AskSheet";
import { goTarget, isTyping, noteSequenceStart, SEQUENCE_MS } from "@/lib/shortcuts";
import { useJade } from "@/lib/store";
import { askSheet, useAskSheet } from "@/lib/askSheet";
import { ui } from "@/lib/ui";
import { CommandMenu } from "./CommandMenu";
import { ProjectDialog } from "./ProjectDialog";
import { requestQuickAddFocus } from "./QuickAdd";
import { TaskDrawer } from "./TaskDrawer";
import { Toast } from "./Toast";
import { BillingBanner } from "./BillingBanner";
import { focusQuickAdd } from "./ViewHeader";
import { Icon, type IconName } from "./ui/Icon";
import t from "./tasks.module.css";
import { Sidebar, useNeedsYouCount } from "./Sidebar";
import { SettingsNav } from "./settings/SettingsShell";
import { rememberAppPath } from "@/lib/settingsNav";
import s from "./shell.module.css";

/** The name of the screen at `pathname`, for the phone top bar. */
function useViewName(pathname: string): string {
  const projects = useJade((st) => st.projects);
  const [, a, b] = pathname.split("/");
  if (a === "p" && b) return Object.values(projects).find((p) => p.key === b)?.name ?? b;
  return { now: "Now", inbox: "Inbox", agents: "Agents", tasks: "My tasks", trash: "Trash", settings: "Settings" }[a ?? ""] ?? "Jade";
}

/** Keeps "(n) " in front of the tab title while n things wait on you (NOTES.md: "(3) Now · Jade"). */
function useTitleCount(count: number, pathname: string) {
  useEffect(() => {
    const apply = () => {
      const bare = document.title.replace(/^\(\d+\) /, "");
      const next = count > 0 ? `(${count}) ${bare}` : bare;
      if (next !== document.title) document.title = next;
    };
    apply();
    // Pages set their own title on mount: put the count back in front of it.
    const el = document.querySelector("title");
    if (!el) return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo.disconnect();
  }, [count, pathname]);
}

/**
 * The app shell (redesign, mockups/now.html): an inverted L. The sidebar sits on the ground; the screen is one content
 * surface inset 8 px with a hairline and a 10 px radius. Route changes cross-fade on the compositor (a View Transition,
 * 160 ms). On a phone the content runs edge to edge under a slim top bar (the sidebar opens from it as a sheet) and a
 * floating tab bar: Now · Inbox · Agents · Tasks · Ask.
 */
export function Shell({ children, onLogout, offline }: { children: React.ReactNode; onLogout: () => void; offline?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [side, setSide] = useState(false);
  const ask = useAskSheet((x) => x.open);
  // The Ask sheet is modal below 1024 px: everything behind it is inert while it is open.
  const askModal = useMediaQuery(BOTTOM_SHEET_QUERY) && ask;
  const name = useViewName(pathname);
  // Split screens (the Inbox's list and detail) fill the whole surface: no page padding, no page scroll.
  const full = pathname === "/inbox";
  // Settings has its own shell: its sub-nav takes the sidebar's column (the sidebar stays as the phone's sheet).
  const settings = pathname.startsWith("/settings");
  useEffect(() => {
    if (!settings) rememberAppPath(`${pathname}${window.location.search}`);
  }, [settings, pathname]);
  const needs = useNeedsYouCount();
  const live = useJade((st) => st.runs?.live.length ?? 0);
  useTitleCount(needs, pathname);

  // The drawer's swipe uses motion's drag code, fetched on first use: fetch it now, so the first swipe isn't missed.
  useEffect(() => {
    void preloadFeatures().catch(() => {});
  }, []);

  // Esc closes one layer at a time (lib/escape.ts); a Board drag keeps Esc for itself. The phone sidebar is the lowest.
  useEffect(() => setEscapeBlocked(() => ui.getState().dragging), []);
  useEscapeLayer(side, ESC_RANK.sidebar, () => setSide(false));

  // Phone: the screen's name fades into the top bar once the page title has scrolled away (transform/opacity only).
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, [pathname]);

  // Keyboard (Ruling 32): ⌘K / Ctrl-K, C, G then N / I / A / T / P / S, Esc. Never while typing. (⌘J: AskSheet.)
  useEffect(() => {
    let gAt = 0;
    const onKey = (e: KeyboardEvent) => {
      const u = ui.getState();
      // Focus inside the task drawer or the New project dialog: those keys are theirs, not ours.
      // (A dialog that is sliding out is inert and no longer counts.)
      const inDialog = !!document.activeElement?.closest('[role="dialog"]:not([inert])');
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        if (u.palette) {
          e.preventDefault();
          u.setPalette(null);
        } else if (!u.newProject && !u.dragging && !inDialog) {
          e.preventDefault();
          u.setPalette("all");
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTyping(document.activeElement) || u.palette || u.newProject || u.dragging || inDialog) {
        gAt = 0;
        return;
      }
      const key = e.key.toLowerCase();
      if (gAt && Date.now() - gAt < SEQUENCE_MS) {
        gAt = 0;
        const to = goTarget(key);
        if (!to) return;
        e.preventDefault();
        if (to === "projects") u.setPalette("projects");
        else {
          setSide(false);
          router.push(to);
        }
        return;
      }
      gAt = 0;
      if (key === "g") {
        gAt = Date.now();
        noteSequenceStart(gAt);
        return;
      }
      if (key === "c") {
        e.preventDefault();
        if (!focusQuickAdd()) {
          requestQuickAddFocus();
          router.push("/tasks");
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [router]);

  const tab = (href: string, icon: IconName, label: string, badge?: React.ReactNode) => {
    const on = pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link href={href} className={s.tab} aria-current={on ? "page" : undefined}>
        <Icon name={icon} size={20} />
        {badge}
        <span>{label}</span>
      </Link>
    );
  };

  // Ruling 39: springs for the drawer; with reduced motion motion/react drops transforms (fades only).
  return (
    <MotionConfig reducedMotion="user">
      <div className={s.app} inert={askModal}>
        {settings && <SettingsNav />}
        <Sidebar open={side} onClose={() => setSide(false)} onLogout={onLogout} sheetOnly={settings} />
        <div className={`${s.sidescrim} ${side ? s.open : ""}`} onClick={() => setSide(false)} aria-hidden />
        <main className={s.main}>
          <div className={`${s.topbar} ${scrolled ? s.scrolled : ""}`}>
            <button className={s.iconbtn} onClick={() => setSide(true)} aria-label="Open navigation" aria-expanded={side}>
              <Icon name="menu" size={18} />
            </button>
            <span className={s.tname}>{name}</span>
            <button className={s.iconbtn} onClick={() => ui.getState().setPalette("all")} aria-label="Search or ask">
              <Icon name="search" size={18} />
            </button>
          </div>
          {/* Keyed by path: a navigation to another screen exits and enters (a View Transition); a change of the query
              alone (a tab of My tasks, the drawer's ?task=) and every in-page update animate nothing. */}
          <ViewTransition key={pathname} enter="jade-page-in" exit="jade-page-out" default="none">
            <div className={`${s.scroll} ${full ? s.scrollFull : ""}`}>
              <div className={`${s.content} ${full ? s.contentFull : ""} ${settings ? s.contentSettings : ""}`}>
                {offline && (
                  <p className={t.notice} role="status">
                    Can&apos;t reach Jade right now. You&apos;re seeing what was loaded; changes will show when it&apos;s back.
                  </p>
                )}
                <BillingBanner />
                {children}
              </div>
            </div>
          </ViewTransition>
        </main>
      </div>
      <nav className={s.tabbar} aria-label="Tabs" inert={askModal}>
        {tab("/now", "now", "Now")}
        {tab(
          "/inbox",
          "inbox",
          "Inbox",
          needs > 0 ? (
            <span className={s.badge} aria-label={`${needs} waiting on you`}>
              {needs}
            </span>
          ) : undefined,
        )}
        {tab("/agents", "agents", "Agents", live > 0 ? <i className={s.livedot} aria-label={`${live} live`} /> : undefined)}
        {tab("/tasks", "tasks", "Tasks")}
        <button type="button" className={s.tab} onClick={() => askSheet.getState().show()} aria-label="Ask Jade" aria-expanded={ask}>
          <Icon name="ask" size={20} />
          <span aria-hidden>Ask</span>
        </button>
      </nav>
      <TaskDrawer />
      <CommandMenu />
      <ProjectDialog />
      <Toast />
    </MotionConfig>
  );
}
