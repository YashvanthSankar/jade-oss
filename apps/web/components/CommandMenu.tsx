"use client";

import { Command } from "cmdk";
import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { askSheet } from "@/lib/askSheet";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { commandMode, defaultChoice, labelMatches, rankTasks, taskScore } from "@/lib/command";
import { projectColor, sidebarProjects } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { useTheme } from "@/lib/theme";
import { ui, useUi } from "@/lib/ui";
import { boardViewOf, useViewMode } from "@/lib/viewMode";
import { requestQuickAddFocus } from "./QuickAdd";
import { StatusIcon } from "./TaskIcons";
import { Icon } from "./ui/Icon";
import { focusQuickAdd } from "./ViewHeader";
import c from "./command.module.css";

interface Item {
  value: string;
  icon: React.ReactNode;
  label: React.ReactNode;
  /** Plain words for matching (and the screen reader). */
  text: string;
  hint?: string[];
  /** Tasks only: the match score (0 = exact ref). */
  score?: number;
  run: () => void;
}

/**
 * ⌘K (Ruling 32, redesign): the one command menu. Go to, Actions and Tasks, or only projects (G then P). Typing `?`
 * first, or pressing Tab, switches to Ask: the Ask sheet opens with the typed text as its draft. It opens with a short
 * rise (160 ms, transform and opacity) and closes at once, so the keyboard never waits.
 */
export function CommandMenu() {
  const mode = useUi((u) => u.palette);
  return mode ? <Palette mode={mode} /> : null;
}

/** Opens the Ask sheet with `text` as the draft (a leading `?` dropped). */
function toAsk(text: string) {
  ui.getState().setPalette(null);
  askSheet.getState().show(text.replace(/^\s*\?\s*/, ""));
}

function Palette({ mode }: { mode: "all" | "projects" }) {
  const router = useRouter();
  const pathname = usePathname();
  const tasks = useJade((s) => s.tasks);
  const projects = useJade((s) => s.projects);
  const view = boardViewOf(pathname, typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("view"));
  const [viewMode, setViewMode] = useViewMode(view);
  const [theme, toggleTheme] = useTheme();
  const [q, setQ] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const asking = mode === "all" && commandMode(q) === "ask";
  // The topmost layer while open: Esc closes ⌘K and nothing under it.
  useEscapeLayer(true, ESC_RANK.menu, () => ui.getState().setPalette(null));

  // Focus the field on open; on close put focus back where it was, unless the chosen action moved it elsewhere.
  useLayoutEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    field.current?.focus();
    const el = panel.current;
    return () => {
      const active = document.activeElement;
      if (prev?.isConnected && (!active || active === document.body || el?.contains(active))) prev.focus({ preventScroll: true });
    };
  }, []);

  const close = () => ui.getState().setPalette(null);
  /** Closes, then runs the action once the menu is gone (so it can move focus). */
  const choose = (fn: () => void) => () => {
    close();
    requestAnimationFrame(fn);
  };

  const groups = useMemo(() => {
    const out: { heading: string; items: Item[] }[] = [];
    const query = q.trim();
    const projectItems: Item[] = sidebarProjects(projects).map((p) => ({
      value: `go:${p.key}`,
      icon: <span className={`dot ${c.dot}`} style={{ background: projectColor(p.color) }} />,
      label: p.name,
      text: `${p.name} ${p.key}`,
      run: () => router.push(`/p/${p.key}`),
    }));

    if (mode === "projects") {
      out.push({ heading: "Projects", items: projectItems.filter((i) => labelMatches(query, i.text)) });
      return out;
    }

    // `?` first: Ask mode, one row that opens the Ask sheet with the question as its draft.
    if (commandMode(q) === "ask") {
      const ask = query.replace(/^\?\s*/, "");
      out.push({
        heading: "Ask Jade",
        items: [{ value: "ask-mode", icon: <Icon name="ask" size={16} />, label: ask ? <>Ask Jade: “{ask}”</> : "Ask Jade anything about your work", text: `Ask ${ask}`, run: () => askSheet.getState().show(ask) }],
      });
      return out;
    }

    if (query) {
      out.push({
        heading: "Ask Jade",
        items: [
          {
            value: "ask",
            icon: <Icon name="ask" size={16} />,
            label: <>Ask “{query}”</>,
            text: `Ask ${query}`,
            run: () => askSheet.getState().send(query),
          },
        ],
      });
    }

    const actions: Item[] = [
      {
        value: "act:new-task",
        icon: <Icon name="plus" />,
        label: "New task",
        text: "New task create add",
        hint: ["C"],
        run: () => {
          if (focusQuickAdd()) return;
          requestQuickAddFocus();
          router.push("/tasks");
        },
      },
      { value: "act:ask", icon: <Icon name="ask" size={16} />, label: "Ask Jade…", text: "Ask Jade chat ai", hint: ["⌘", "J"], run: () => askSheet.getState().show() },
      { value: "act:new-project", icon: <Icon name="plus" />, label: "New project", text: "New project create", run: () => ui.getState().setNewProject(true) },
      { value: "act:agent-key", icon: <Icon name="terminal" />, label: "Connect an agent", text: "Connect an agent create an agent key api mcp", run: () => router.push("/settings/agents") },
    ];
    if (view) {
      const toBoard = viewMode === "list";
      actions.push({
        value: "act:view",
        icon: <Icon name={toBoard ? "board" : "list"} />,
        label: toBoard ? "Switch to Board" : "Switch to List",
        text: toBoard ? "Switch to Board view kanban" : "Switch to List view",
        run: () => setViewMode(toBoard ? "board" : "list"),
      });
    }
    actions.push({
      value: "act:theme",
      icon: <Icon name={theme === "dark" ? "sun" : "moon"} />,
      label: "Switch theme",
      text: `Switch theme ${theme === "dark" ? "light" : "dark"} mode`,
      run: toggleTheme,
    });
    actions.push({ value: "act:trash", icon: <Icon name="trash" />, label: "Open Trash", text: "Open Trash deleted restore", run: () => router.push("/trash") });

    const go: Item[] = [
      { value: "go:/now", icon: <Icon name="now" />, label: "Now", text: "Now home mission control", hint: ["G", "N"], run: () => router.push("/now") },
      { value: "go:/inbox", icon: <Icon name="inbox" />, label: "Inbox", text: "Inbox questions review needs you", hint: ["G", "I"], run: () => router.push("/inbox") },
      { value: "go:/agents", icon: <Icon name="agents" />, label: "Agents", text: "Agents keys runs", hint: ["G", "A"], run: () => router.push("/agents") },
      { value: "go:/tasks", icon: <Icon name="tasks" />, label: "My tasks", text: "My tasks today", hint: ["G", "T"], run: () => router.push("/tasks") },
      { value: "go:/tasks?view=upcoming", icon: <Icon name="tasks" />, label: "Upcoming", text: "Upcoming tasks", run: () => router.push("/tasks?view=upcoming") },
      { value: "go:/settings", icon: <Icon name="settings" />, label: "Settings", text: "Settings AI key model provider theme", hint: ["G", "S"], run: () => router.push("/settings/account") },
      ...projectItems,
    ];
    // With nothing typed: Go to, then Actions (the mockup's order). With a query, Ask Jade leads (below).
    out.push({ heading: "Go to", items: go.filter((i) => labelMatches(query, i.text)) });
    out.push({ heading: "Actions", items: actions.filter((i) => labelMatches(query, i.text)) });

    if (query) {
      out.push({
        heading: "Tasks",
        items: rankTasks(query, Object.values(tasks)).map((t) => ({
          value: `task:${t.id}`,
          icon: <StatusIcon status={t.status} />,
          label: (
            <>
              <span className={`mono ${c.ref}`}>{t.ref}</span>
              <span className={c.title}>{t.title}</span>
            </>
          ),
          text: `${t.ref} ${t.title}`,
          score: taskScore(query, t) ?? 9,
          run: () => ui.getState().openDrawer(t.id),
        })),
      });
    }
    const kept = out.filter((g) => g.items.length);
    // cmdk selects the first row after each keystroke, so the row ↵ should run goes first: an exact
    // ref, an action or place named by the query, or a task matched by title; else Ask Jade.
    const best = defaultChoice(query, kept.map((g) => ({ group: g.heading, items: g.items })));
    const at = kept.findIndex((g) => g.items.some((i) => i.value === best));
    if (at < 0 || (at === 0 && kept[0]!.items[0]!.value === best)) return kept;
    const lead = kept[at]!;
    const items = [lead.items.find((i) => i.value === best)!, ...lead.items.filter((i) => i.value !== best)];
    return [{ ...lead, items }, ...kept.filter((_, k) => k !== at)];
  }, [q, mode, projects, tasks, router, view, viewMode, setViewMode, theme, toggleTheme]);

  return (
    <div
      className={c.layer}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panel}
        className={c.pal}
        role="dialog"
        aria-modal="true"
        aria-label={mode === "projects" ? "Go to a project" : "Command menu"}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          } else if (e.key === "Tab") {
            // Tab switches to Ask with what is typed (the projects picker has no Ask).
            e.preventDefault();
            if (mode === "all") toAsk(q);
          }
        }}
      >
        <Command label="Command menu" shouldFilter={false} loop vimBindings={false}>
          <div className={c.in}>
            {asking ? <Icon name="ask" size={16} /> : <Icon name="search" />}
            <Command.Input
              ref={field}
              value={q}
              onValueChange={setQ}
              placeholder={mode === "projects" ? "Go to a project" : "Search, jump or run a command…"}
            />
            <span className="kbd" aria-hidden>
              esc
            </span>
          </div>
          <Command.List className={c.list}>
            <Command.Empty className={c.none}>{mode === "projects" ? "No projects match." : "No matches."}</Command.Empty>
            {groups.map((g) => (
              <Command.Group key={g.heading} heading={g.heading}>
                {g.items.map((it) => (
                  <Command.Item key={it.value} value={it.value} keywords={[it.text]} onSelect={choose(it.run)} className={c.o}>
                    {it.icon}
                    <span className={c.label}>{it.label}</span>
                    {it.hint && (
                      <span className={c.hint}>
                        {it.hint.map((h) => (
                          <span key={h} className="kbd">
                            {h}
                          </span>
                        ))}
                      </span>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
        <div className={c.foot} aria-hidden>
          {!asking && (
            <>
              <span>
                <span className="kbd">↑</span>
                <span className="kbd">↓</span>move
              </span>
              <span>
                <span className="kbd">↵</span>open
              </span>
            </>
          )}
          {mode === "all" && (
            <span className={c.askhint}>
              {asking ? (
                <>
                  <span className="kbd">↵</span>opens Ask Jade with this as the draft
                </>
              ) : (
                <>
                  Type <span className="kbd">?</span> or <span className="kbd">Tab</span> to ask Jade
                </>
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
