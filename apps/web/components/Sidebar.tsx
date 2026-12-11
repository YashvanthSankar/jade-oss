"use client";

import { runDisplay } from "@jade/core";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ago } from "@/lib/agents";
import { useNeedsYou } from "@/lib/useNeedsYou";
import { initial, localIsoDate, navCounts, projectColor, sidebarProjects } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { askSheet, useAskSheet } from "@/lib/askSheet";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { ui } from "@/lib/ui";
import { useTheme } from "@/lib/theme";
import { useNow } from "@/lib/useNow";
import { useWorking } from "@/lib/useWorking";
import { useToday } from "@/lib/useToday";
import { SHEETS_QUERY, useSheetMoving } from "@/lib/useMotion";
import { useSwipeDismiss } from "@/lib/useSwipeDismiss";
import { useAccount } from "@/lib/account";
import { createWorkspace, switchWorkspace } from "@/lib/api";
import { Icon, type IconName } from "./ui/Icon";
import { StateGlyph, STATE_WORD } from "./ui/StateGlyph";
import s from "./shell.module.css";

/**
 * How many things wait on a person (the Inbox count, the tab bar badge and the tab title): agents' questions and loops,
 * claims that expired with nobody on the task since, and memory to review (not for viewers). The same list Now and the
 * Inbox show (lib/useNeedsYou.ts).
 */
export function useNeedsYouCount(): number {
  return useNeedsYou().items.length;
}

/** Whether `href` is the screen at `pathname` (a section and everything under it). */
const isOn = (pathname: string, href: string) => pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));

/**
 * The sidebar (redesign, mockups/now.html): on the ground, beside the content surface. Workspace on top, then search,
 * Now · Inbox · Agents · My tasks, the projects, and Settings, Help and you at the bottom. On a phone it is a sheet
 * opened from the top bar (a swipe to the left puts it away).
 */
export function Sidebar({ open, onClose, onLogout, sheetOnly }: { open: boolean; onClose: () => void; onLogout: () => void; /** Settings: only the phone's sheet. */ sheetOnly?: boolean }) {
  const pathname = usePathname();
  const me = useJade((st) => st.me);
  const workspace = useJade((st) => st.workspace);
  const projects = useJade((st) => st.projects);
  const tasks = useJade((st) => st.tasks);
  const today = localIsoDate(useToday());
  const counts = useMemo(() => navCounts(projects, tasks, today), [projects, tasks, today]);
  const list = useMemo(() => sidebarProjects(projects), [projects]);
  const role = useJade((st) => st.role);
  const runs = useJade((st) => st.runs);
  const needs = useNeedsYouCount();
  const live = runs?.live.length ?? 0;
  // Agents writing without a claimed run (plain REST/MCP writes) still count as working.
  const working = useWorking().length;
  // On a phone the sidebar is a sheet: a swipe to the left puts it away (Ruling 39).
  const sheet = useSwipeDismiss<HTMLElement>({ axis: "left", active: () => open && window.matchMedia(SHEETS_QUERY).matches, onDismiss: onClose });
  const moving = useSheetMoving(open);

  const nav = (href: string, icon: React.ReactNode, label: string, extra?: React.ReactNode, hint?: string[]) => {
    const on = isOn(pathname, href.split("?")[0]!);
    return (
      <Link key={href} href={href} className={`${s.nav} ${on ? s.on : ""}`} aria-current={on ? "page" : undefined} onClick={onClose}>
        {icon}
        <span className={s.label}>{label}</span>
        {extra ??
          (hint && (
            <span className={s.hint} aria-hidden>
              {hint.map((k) => (
                <span key={k} className="kbd">
                  {k}
                </span>
              ))}
            </span>
          ))}
      </Link>
    );
  };
  const icon = (name: IconName) => <Icon name={name} className={s.ic} />;

  return (
    <aside ref={sheet} className={`${s.side} ${open ? s.open : ""} ${moving ? s.moving : ""} ${sheetOnly ? s.sheetOnly : ""}`} aria-label="Navigation">
      <div className={s.top}>
        <WorkspaceSwitcher name={workspace?.name ?? ""} id={workspace?.id ?? null} onClose={onClose} />
        <button className={`${s.iconbtn} ${s.sideclose}`} onClick={onClose} aria-label="Close navigation">
          <Icon name="x" />
        </button>
      </div>
      <button
        className={s.search}
        type="button"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => {
          onClose();
          ui.getState().setPalette("all");
        }}
      >
        <Icon name="search" />
        <span>Search or ask</span>
        <span className="kbd">⌘K</span>
      </button>
      <nav className={s.navs} aria-label="Screens">
        {nav("/now", icon("now"), "Now", undefined, ["G", "N"])}
        {nav(
          "/inbox",
          icon("inbox"),
          "Inbox",
          needs > 0 ? (
            <span className={`${s.count} ${s.amber}`} data-testid="inbox-count" aria-label={`${needs} waiting on you`}>
              {needs}
            </span>
          ) : undefined,
          ["G", "I"],
        )}
        {nav(
          "/agents",
          icon("agents"),
          "Agents",
          live > 0 ? (
            <span className={s.livecount} data-testid="agents-live" aria-label={`${live} live`}>
              <i />
              {live}
            </span>
          ) : working > 0 ? (
            <span className={s.livecount}>
              <i />
              {working} working
            </span>
          ) : undefined,
          ["G", "A"],
        )}
        {nav("/tasks", icon("tasks"), "My tasks", counts.today ? <span className={s.count}>{counts.today}</span> : undefined, ["G", "T"])}
      </nav>
      <div className={s.group}>
        <span>Projects</span>
        {role !== "viewer" && (
          <button
            type="button"
            className={s.groupAdd}
            aria-label="New project"
            onClick={() => {
              onClose();
              ui.getState().setNewProject(true);
            }}
          >
            <Icon name="plus" size={14} />
          </button>
        )}
      </div>
      <nav className={s.navs} aria-label="Projects">
        {list.length === 0 && <div className={s.none}>No projects yet</div>}
        {list.map((p) =>
          nav(
            `/p/${p.key}`,
            <span className={s.pdot}>
              <span className="dot" style={{ background: projectColor(p.color) }} />
            </span>,
            p.name,
            counts.byProject[p.id] ? <span className={s.count}>{counts.byProject[p.id]}</span> : undefined,
          ),
        )}
        {nav("/trash", icon("trash"), "Trash")}
      </nav>
      <div className={s.foot}>
        <AgentCard onClose={onClose} />
        {nav("/settings/account", icon("settings"), "Settings", undefined, ["G", "S"])}
        <a className={s.nav} href="/docs" target="_blank" rel="noreferrer">
          {icon("help")}
          <span className={s.label}>Help</span>
        </a>
        <UserRow name={me?.name ?? ""} email={me?.email ?? null} onLogout={onLogout} onClose={onClose} />
      </div>
    </aside>
  );
}

/**
 * Who is working on what, right now: the run that most needs a look (waiting on you first), in the state words of
 * runDisplay(); else the newest agent write from the feed; else how to connect one.
 */
function AgentCard({ onClose }: { onClose: () => void }) {
  const runs = useJade((st) => st.runs);
  const working = useWorking();
  const keys = useJade((st) => st.agentKeys);
  const tasks = useJade((st) => st.tasks);
  const now = useNow();
  const live = runs?.live ?? [];
  const rank = (x: (typeof live)[number]) => (x.state === "waiting_on_you" ? 0 : x.loopFlag ? 1 : x.state === "paused" ? 3 : 2);
  const top = [...live].sort((a, b) => rank(a) - rank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt))[0];

  if (top) {
    const state = runDisplay(top, now);
    return (
      <Link href="/now" onClick={onClose} className={s.agentcard} aria-live="polite" data-agent-card="working" title="See every agent on Now">
        <div className={s.who}>
          <StateGlyph state={state} bare />
          <span className={s.whoName}>{top.agent.name}</span>
          {live.length > 1 && <span className={s.more}>+{live.length - 1}</span>}
        </div>
        <div className={s.doing}>
          <span className={s[`w_${state}`]}>{STATE_WORD[state]}</span> <span className="mono">{top.task.ref}</span> {top.task.title}
        </div>
      </Link>
    );
  }
  const w = working[0];
  if (w) {
    const title = w.latest.ref ? (Object.values(tasks).find((t) => t.ref === w.latest.ref)?.title ?? w.latest.title) : w.latest.title;
    return (
      <Link href="/now" onClick={onClose} className={s.agentcard} aria-live="polite" data-agent-card="working" title="See every agent on Now">
        <div className={s.who}>
          <StateGlyph state="working" bare />
          <span className={s.whoName}>{w.name}</span>
          {working.length > 1 && <span className={s.more}>+{working.length - 1}</span>}
        </div>
        <div className={s.doing}>
          {w.latest.verb} {w.latest.ref && <span className="mono">{w.latest.ref}</span>} {title} · {ago(w.latest.at, now).toLowerCase()}
        </div>
      </Link>
    );
  }
  const keyed = (keys ?? []).filter((k) => !k.revokedAt);
  return (
    <div className={s.agentcard} aria-live="polite" data-agent-card="idle">
      <div className={s.who}>
        <span className={s.idle} aria-hidden />
        <span className={s.whoName}>{keyed.length ? "No agents working" : "No agents connected"}</span>
      </div>
      <div className={s.doing}>
        {keyed.length ? (
          `${keyed.length} ${keyed.length === 1 ? "key" : "keys"} ready`
        ) : (
          <Link href="/settings/agents" onClick={onClose} className={s.cardlink}>
            Connect an agent
          </Link>
        )}
      </div>
    </div>
  );
}

/** Closes a popup menu on an outside press, or on Esc when it is the topmost layer. */
function useDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEscapeLayer(open, ESC_RANK.menu, close);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, ref, close]);
}

/**
 * The workspace at the top of the sidebar, and the quiet switcher (Task 26): every workspace this person belongs to,
 * and (hosted) "Create a workspace". A switch reloads the app on the other workspace.
 */
function WorkspaceSwitcher({ name, id, onClose }: { name: string; id: string | null; onClose: () => void }) {
  const account = useAccount();
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const list = account?.workspaces ?? [];
  const canSwitch = list.length > 1 || account?.hosted === true;
  const close = useMemo(() => () => setMenu(false), []);
  useDismiss(menu, ref, close);

  const go = async (target: string | "new") => {
    if (busy) return;
    setBusy(target);
    setError(null);
    try {
      if (target === "new") await createWorkspace();
      else await switchWorkspace(target);
      onClose();
      window.location.assign(target === "new" ? "/onboarding" : "/now");
    } catch {
      setBusy(null);
      setError(target === "new" ? "Couldn't create a workspace." : "Couldn't switch. Try again.");
    }
  };

  const label = (
    <>
      <span className={s.wsmark} aria-hidden>
        {initial(name)}
      </span>
      <span className={s.wsname}>{name}</span>
      <Icon name="down" className={s.chev} />
    </>
  );
  // Always a menu (the chevron says so): the workspace's settings, and the other workspaces when there are any.
  return (
    <div className={s.wswrap} ref={ref}>
      <button
        type="button"
        className={`${s.ws} ${s.wsbtn}`}
        title={name}
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label={canSwitch ? `Workspace: ${name}. Switch workspace` : `Workspace: ${name}`}
        onClick={() => setMenu((m) => !m)}
      >
        {label}
      </button>
      {menu && (
        <div className={`${s.menu} ${s.wsmenu}`} role="menu" aria-label="Workspaces">
          <Link
            className={s.item}
            role="menuitem"
            href="/settings/workspace"
            onClick={() => {
              setMenu(false);
              onClose();
            }}
          >
            <Icon name="settings" />
            Workspace settings
          </Link>
          {canSwitch && (
            <>
              <hr className={s.rule} />
              <div className={s.mh}>Workspaces</div>
            </>
          )}
          {(canSwitch ? list : []).map((w) => (
            <button
              key={w.id}
              type="button"
              role="menuitemradio"
              aria-checked={w.id === id}
              className={s.item}
              disabled={busy !== null}
              onClick={() => (w.id === id ? setMenu(false) : void go(w.id))}
            >
              <span className={`av ${s.wsav}`}>{initial(w.name)}</span>
              <span className={s.wsitem}>{w.name}</span>
              <span className={s.wsrole}>{busy === w.id ? "Switching…" : w.id === id ? <Icon name="check" size={14} /> : w.role}</span>
            </button>
          ))}
          {account?.hosted && (
            <>
              <hr className={s.rule} />
              <button type="button" role="menuitem" className={s.item} disabled={busy !== null} onClick={() => void go("new")}>
                <Icon name="plus" />
                {busy === "new" ? "Creating…" : "Create a workspace"}
              </button>
            </>
          )}
          {error && (
            <p className={s.wserr} role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** You: the account menu (Settings, Log out), Ask Jade (⌘J) and the theme. */
function UserRow({ name, email, onLogout, onClose }: { name: string; email: string | null; onLogout: () => void; onClose: () => void }) {
  const [theme, toggleTheme] = useTheme();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useMemo(() => () => setMenu(false), []);
  useDismiss(menu, ref, close);
  const askOpen = useAskSheet((x) => x.open);

  return (
    <div className={s.me} ref={ref}>
      <button className={s.meBtn} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
        <span className="av">{initial(name)}</span>
        <span className={s.name}>{name}</span>
      </button>
      <button
        className={s.iconbtn}
        onClick={() => {
          onClose();
          askSheet.getState().show();
        }}
        aria-label="Ask Jade"
        aria-expanded={askOpen}
        aria-keyshortcuts="Meta+J Control+J"
        title="Ask Jade  ⌘J"
      >
        <Icon name="ask" />
      </button>
      <button className={s.iconbtn} onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>
        <Icon name={theme === "dark" ? "sun" : "moon"} />
      </button>
      {menu && (
        <div className={`${s.menu} ${s.memenu}`} role="menu">
          <div className={s.id}>
            <b>{name}</b>
            {email && <span>{email}</span>}
          </div>
          <Link
            className={s.item}
            role="menuitem"
            href="/settings/account"
            onClick={() => {
              setMenu(false);
              onClose();
            }}
            autoFocus
          >
            <Icon name="settings" />
            Settings
          </Link>
          <button className={s.item} role="menuitem" onClick={onLogout}>
            <Icon name="logout" />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
