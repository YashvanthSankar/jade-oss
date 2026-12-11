"use client";

import type { Priority, Status, Task, TaskPatch } from "@jade/core";
import { AnimatePresence, motion, useDragControls, useIsPresent } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { actions, isTempId } from "@/lib/actions";
import { askSheet, useAskSheet } from "@/lib/askSheet";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { taskActivity, type ActivityLine } from "@/lib/api";
import { dayMonth, hhmm, localIsoDate, projectColor, shortDate } from "@/lib/derive";
import { formatEstimate, parseEstimate } from "@/lib/estimate";
import { isCommittableDate, isHttpUrl } from "@/lib/validate";
import { useJade } from "@/lib/store";
import { SPRINGS, shouldDismiss } from "@/lib/motion";
import { ui, useUi } from "@/lib/ui";
import { PHONE_QUERY, useMediaQuery, useMotionVariants } from "@/lib/useMotion";
import { ChevronDown, CloseIcon } from "./Icons";
import { LinkIcon, PRIORITY_LABEL, PriorityIcon, STATUS_LABEL, StatusIcon, TrashIcon } from "./TaskIcons";
import { Timeline } from "./Timeline";
import d from "./drawer.module.css";

const STATUSES: Status[] = ["backlog", "todo", "in_progress", "blocked", "done", "cancelled"];
const ISSUE_TYPES = { bug: "Bug", feature: "Feature", question: "Question" } as const;
const SEVERITIES = { low: "Low", medium: "Medium", high: "High", critical: "Critical" } as const;

/** From this width the Ask sheet sits on the right and the page stays live (AskSheet.tsx). */
const WIDE_QUERY = "(min-width: 1024px)";

/** Keeps `?task=REF` in the address bar while the drawer is open, so a reload or a shared link reopens it. */
function syncUrl(ref: string | null) {
  const url = new URL(window.location.href);
  if (ref) url.searchParams.set("task", ref);
  else url.searchParams.delete("task");
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

/** The drawer for the task in ui.drawerId. Esc or the close button shuts it. */
export function TaskDrawer() {
  const drawerId = useUi((u) => u.drawerId);
  const tasks = useJade((s) => s.tasks);
  const ready = useJade((s) => s.ready);

  // Below 1024 px the Ask sheet is a modal bottom sheet: a task opened from it (a receipt's ref) takes the screen,
  // and the sheet steps aside (its conversation stays). From 1024 px the drawer opens beside the sheet instead.
  useEffect(() => {
    if (drawerId && !window.matchMedia(WIDE_QUERY).matches) askSheet.getState().hide();
  }, [drawerId]);

  // Open from ?task=REF on first load.
  useEffect(() => {
    if (!ready) return;
    const ref = new URL(window.location.href).searchParams.get("task");
    if (!ref || ui.getState().drawerId) return;
    const t = Object.values(tasks).find((x) => x.ref === ref.toUpperCase());
    if (t) ui.getState().openDrawer(t.id);
    else syncUrl(null);
    // only once, when the workspace arrives
  }, [ready]);

  useEffect(() => {
    if (!drawerId) syncUrl(null);
  }, [drawerId]);

  // Open and close slide on a spring (Ruling 39); switching tasks swaps the contents in place.
  return <AnimatePresence>{drawerId && <DrawerSheet key="drawer" id={drawerId} />}</AnimatePresence>;
}

function close() {
  ui.getState().openDrawer(null);
}

/**
 * The sheet itself: in from the right (from the bottom on a phone) like a UIKit sheet, and on touch a
 * swipe on its header toward the edge dismisses it. While it slides out it is inert, so focus, clicks
 * and the screen reader are already elsewhere: the close happened when the state changed.
 */
function DrawerSheet({ id }: { id: string }) {
  const resolved = useJade((s) => s.resolved);
  const realId = resolved[id] ?? id;
  const task = useJade((s) => s.tasks[realId]);
  const ref = useRef<HTMLElement>(null);
  const present = useIsPresent();
  const phone = useMediaQuery(PHONE_QUERY);
  const v = useMotionVariants();
  const variants = phone ? v.drawerUp : v.drawerSide;
  const controls = useDragControls();
  // Beside the Ask sheet on a wide screen, so neither covers the other.
  const askOpen = useAskSheet((x) => x.open);
  const wide = useMediaQuery(WIDE_QUERY);
  const beside = askOpen && wide;
  // Who opened it (a row, a receipt's ref, a ⌘K result): focus goes back there when it closes.
  const [opener] = useState<HTMLElement | null>(() => (typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));

  // Esc closes the drawer when it is the topmost layer (lib/escape.ts; a Board drag's Esc cancels the drag only).
  useEscapeLayer(present, ESC_RANK.drawer, close);

  // Closing: focus leaves the sliding-out sheet at once (it is inert) and goes back to whoever opened it, if that is
  // still on screen; otherwise it is simply let go.
  useLayoutEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    if (present || !active || !ref.current?.contains(active)) return;
    active.blur();
    if (opener?.isConnected && !opener.closest("[inert]")) opener.focus({ preventScroll: true });
  }, [present, opener]);

  // Each task opened takes focus (switching tasks too).
  useEffect(() => {
    if (present) ref.current?.focus({ preventScroll: true });
  }, [id, present]);

  useEffect(() => {
    if (present && task && !isTempId(task.id)) syncUrl(task.ref);
  }, [task, present]);

  return (
    <motion.aside
      className={`${d.drawer} ${beside ? d.besideAsk : ""}`}
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-label={task ? `Task ${task.ref}` : "Task"}
      aria-hidden={present ? undefined : true}
      inert={!present}
      data-testid="drawer"
      initial={variants.initial}
      animate={variants.animate}
      exit={variants.exit}
      drag={phone ? "y" : "x"}
      dragListener={false}
      dragControls={controls}
      dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
      dragElastic={phone ? { top: 0.04, bottom: 1 } : { left: 0.04, right: 1 }}
      dragMomentum={false}
      dragTransition={{ bounceStiffness: SPRINGS.sheet.stiffness, bounceDamping: SPRINGS.sheet.damping }}
      onPointerDown={(e) => {
        // Touch only, and only from the header (the body scrolls; mice select text).
        const target = e.target as Element;
        if (e.pointerType !== "touch" || !present || !target.closest(`.${d.head}`) || target.closest("select,input,textarea")) return;
        controls.start(e);
      }}
      onDragEnd={(_, info) => {
        const el = ref.current;
        if (!el) return;
        const swipe = phone
          ? { offset: info.offset.y, velocity: info.velocity.y, size: el.offsetHeight }
          : { offset: info.offset.x, velocity: info.velocity.x, size: el.offsetWidth };
        if (shouldDismiss(swipe)) close();
      }}
    >
      {task ? (
        <Body key={id} task={task} />
      ) : (
        <>
          <div className={d.head}>
            <span className={d.sp} />
            <button className={d.hbtn} onClick={close} aria-label="Close task">
              <CloseIcon />
            </button>
          </div>
          <p className={d.gone}>This task was deleted, or moved somewhere you can&apos;t see.</p>
        </>
      )}
    </motion.aside>
  );
}

/** A text value edited in place: saved on blur (or Enter for one-liners), Esc puts the saved value back. */
function useDraft(value: string, save: (v: string) => void) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  // Follow outside changes (another window, an agent) while not editing.
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  const props = {
    value: draft,
    onFocus: () => {
      editing.current = true;
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: () => {
      editing.current = false;
      if (draft !== value) save(draft);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        editing.current = false;
        setDraft(value);
        e.currentTarget.blur();
      }
    },
  };
  /** Puts the saved value back (after an edit that wasn't understood). */
  const reset = () => setDraft(value);
  return { props, reset };
}

function Body({ task: t }: { task: Task }) {
  const projects = useJade((s) => s.projects);
  const tasks = useJade((s) => s.tasks);
  const me = useJade((s) => s.me);
  const agents = useJade((s) => s.agents);
  const assignable = useJade((s) => s.assignable);
  // Agents this task can be given to: active keys that reach its project (Ruling 42).
  const pickable = useMemo(() => assignable.filter((a) => a.projectIds.includes(t.projectId)), [assignable, t.projectId]);
  const project = projects[t.projectId];
  const save = (patch: TaskPatch) => void actions.update(t.id, patch);

  const title = useDraft(t.title, (v) => {
    const clean = v.replace(/\s+/g, " ").trim();
    if (clean && clean !== t.title) save({ title: clean.slice(0, 500) });
    else title.reset();
  });
  const desc = useDraft(t.description, (v) => save({ description: v }));
  const steps = useDraft(t.steps ?? "", (v) => save({ steps: v.trim() ? v : null }));
  const est = useDraft(formatEstimate(t.estimateMinutes), (v) => {
    const m = parseEstimate(v);
    if (m === undefined) return void est.reset();
    if (m !== t.estimateMinutes) save({ estimateMinutes: m });
    else est.reset();
  });

  const parents = useMemo(() => {
    // Not itself, not one of its own subtasks (no cycles), same project, not done.
    const isDescendant = (x: Task): boolean => {
      let p = x.parentId;
      for (let i = 0; p && i < 50; i++) {
        if (p === t.id) return true;
        p = tasks[p]?.parentId ?? null;
      }
      return false;
    };
    return Object.values(tasks)
      .filter((x) => x.projectId === t.projectId && x.id !== t.id && !isTempId(x.id) && (x.id === t.parentId || (x.status !== "done" && x.status !== "cancelled")) && !isDescendant(x))
      .sort((a, b) => a.number - b.number);
  }, [tasks, t.id, t.projectId, t.parentId]);
  const parent = t.parentId ? tasks[t.parentId] : undefined;
  const assignedAgent = t.assigneeAgentKeyId;

  return (
    <>
      <div className={d.head}>
        <label className={d.proj} title="Move to another project">
          <span className="dot" style={{ background: project ? projectColor(project.color) : "var(--p-inb)" }} />
          <span className={d.pname}>{project?.name ?? "Project"}</span>
          <ChevronDown size={12} />
          <select aria-label="Project" value={t.projectId} onChange={(e) => void actions.move(t.id, e.target.value)}>
            {Object.values(projects)
              .filter((p) => !p.archivedAt || p.id === t.projectId)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <span className={d.sep}>/</span>
        <span className={`${d.ref} mono`}>{t.ref}</span>
        <span className={d.sp} />
        <button
          className={d.hbtn}
          onClick={() => {
            actions.remove(t.id);
            close();
          }}
          aria-label="Move to Trash"
          title="Move to Trash"
        >
          <TrashIcon />
        </button>
        <button className={d.hbtn} onClick={close} aria-label="Close task" title="Close (Esc)">
          <CloseIcon />
        </button>
      </div>

      <div className={d.body}>
        <div className={d.titleRow}>
          <textarea
            className={d.title}
            aria-label="Title"
            rows={1}
            {...title.props}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              } else title.props.onKeyDown(e);
            }}
          />
        </div>

        <div className={d.props}>
          <span className={d.k}>Status</span>
          <div className={d.val}>
            <label className={d.field}>
              <StatusIcon status={t.status} />
              <span className={d.txt}>{STATUS_LABEL[t.status]}</span>
              <select aria-label="Status" value={t.status} onChange={(e) => void actions.setStatus(t.id, e.target.value as Status)}>
                {STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABEL[st]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <span className={d.k}>Priority</span>
          <div className={d.val}>
            <label className={d.field} style={{ color: "var(--ink2)" }}>
              <PriorityIcon priority={t.priority} />
              <span className={`${d.txt} ${t.priority === 0 ? d.muted : ""}`}>{PRIORITY_LABEL[t.priority]}</span>
              <select aria-label="Priority" value={t.priority} onChange={(e) => save({ priority: Number(e.target.value) as Priority })}>
                {PRIORITY_LABEL.map((l, i) => (
                  <option key={l} value={i}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <span className={d.k}>Due</span>
          <DateField label="Due date" value={t.due} onChange={(v) => save({ due: v })} />

          <span className={d.k}>Start</span>
          <DateField label="Start date" value={t.start} onChange={(v) => save({ start: v })} />

          <span className={d.k}>Labels</span>
          <Labels labels={t.labels} onChange={(labels) => save({ labels })} />

          <span className={d.k}>Assignee</span>
          <div className={d.val}>
            <label className={d.field}>
              {assignedAgent ? (
                <span className="av c" style={{ width: 18, height: 18, fontSize: 10 }}>
                  {(agents[assignedAgent] ?? "A")[0]}
                </span>
              ) : t.assigneeUserId ? (
                <span className="av y" style={{ width: 18, height: 18, fontSize: 10 }}>
                  {t.assigneeUserId === me?.id ? (me?.name[0] ?? "Y") : "?"}
                </span>
              ) : null}
              <span className={`${d.txt} ${!assignedAgent && !t.assigneeUserId ? d.muted : ""}`}>
                {assignedAgent ? (agents[assignedAgent] ?? "An agent") : t.assigneeUserId ? (t.assigneeUserId === me?.id ? "You" : "Someone else") : "No one"}
              </span>
              <select
                aria-label="Assignee"
                value={assignedAgent ? `agent:${assignedAgent}` : t.assigneeUserId ? `user:${t.assigneeUserId}` : ""}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "") save({ assigneeUserId: null, assigneeAgentKeyId: null });
                  else if (v.startsWith("user:")) save({ assigneeUserId: v.slice(5), assigneeAgentKeyId: null });
                  else if (v.startsWith("agent:")) save({ assigneeAgentKeyId: v.slice(6), assigneeUserId: null });
                }}
              >
                <option value="">No one</option>
                {me && <option value={`user:${me.id}`}>You ({me.name})</option>}
                {t.assigneeUserId && t.assigneeUserId !== me?.id && <option value={`user:${t.assigneeUserId}`}>Someone else</option>}
                {(pickable.length > 0 || assignedAgent) && (
                  <optgroup label="Agents">
                    {assignedAgent && !pickable.some((a) => a.keyId === assignedAgent) && (
                      <option value={`agent:${assignedAgent}`}>{agents[assignedAgent] ?? "An agent"}</option>
                    )}
                    {pickable.map((a) => (
                      <option key={a.keyId} value={`agent:${a.keyId}`}>
                        {a.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          </div>

          <span className={d.k}>Estimate</span>
          <div className={d.val}>
            <input
              className={d.input}
              aria-label="Estimate"
              placeholder="e.g. 1h 30m"
              style={{ width: 140 }}
              {...est.props}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else est.props.onKeyDown(e);
              }}
            />
          </div>

          <span className={d.k}>Parent</span>
          <div className={d.val}>
            <label className={d.field}>
              <span className={`${d.txt} ${parent ? "" : d.muted}`}>
                {parent ? (
                  <>
                    <span className="mono" style={{ color: "var(--faint)", marginRight: 6 }}>
                      {parent.ref}
                    </span>
                    {parent.title}
                  </>
                ) : (
                  "None"
                )}
              </span>
              <select aria-label="Parent task" value={t.parentId ?? ""} onChange={(e) => save({ parentId: e.target.value || null })}>
                <option value="">None</option>
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.ref} · {p.title}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <span className={d.k}>Kind</span>
          <div className={d.val}>
            <div className={d.seg} role="group" aria-label="Kind" style={{ marginLeft: 8 }}>
              {(["task", "issue"] as const).map((k) => (
                <button
                  key={k}
                  aria-pressed={t.kind === k}
                  onClick={() => t.kind !== k && save(k === "task" ? { kind: "task" } : { kind: "issue", issueType: t.issueType ?? "bug" })}
                >
                  {k === "task" ? "Task" : "Issue"}
                </button>
              ))}
            </div>
          </div>

          {t.kind === "issue" && (
            <>
              <span className={d.k}>Type</span>
              <div className={d.val}>
                <label className={d.field}>
                  <span className={`${d.txt} ${t.issueType ? "" : d.muted}`}>{t.issueType ? ISSUE_TYPES[t.issueType] : "Not set"}</span>
                  <ChevronDown size={12} />
                  <select aria-label="Issue type" value={t.issueType ?? ""} onChange={(e) => save({ issueType: (e.target.value || null) as Task["issueType"] })}>
                    <option value="">Not set</option>
                    {Object.entries(ISSUE_TYPES).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <span className={d.k}>Severity</span>
              <div className={d.val}>
                <label className={d.field}>
                  <span className={`${d.txt} ${t.severity ? "" : d.muted}`} style={t.severity === "critical" ? { color: "var(--negative)", fontWeight: 500 } : undefined}>
                    {t.severity ? SEVERITIES[t.severity] : "Not set"}
                  </span>
                  <ChevronDown size={12} />
                  <select aria-label="Severity" value={t.severity ?? ""} onChange={(e) => save({ severity: (e.target.value || null) as Task["severity"] })}>
                    <option value="">Not set</option>
                    {Object.entries(SEVERITIES).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}
        </div>

        <div className={d.sec}>
          <div className={d.sh}>Description</div>
          <textarea className={d.area} aria-label="Description" placeholder="Add details, context or a checklist" {...desc.props} />
        </div>

        {t.kind === "issue" && (
          <div className={d.sec}>
            <div className={d.sh}>Steps to reproduce</div>
            <textarea className={d.area} aria-label="Steps to reproduce" placeholder={"1. Open…\n2. Tap…\n3. See…"} {...steps.props} />
          </div>
        )}

        <Links links={t.links} onChange={(links) => save({ links })} />

        <Timeline task={t} />

        <Meta task={t} />
      </div>
    </>
  );
}

/**
 * Due/start. Typing fires a change per keystroke (0002-, 0020-, 0202-, 2027-…), so it keeps a draft and
 * saves on blur or Enter. A change with no key just before it (the date picker, or the field's own
 * clear) saves at once. Esc puts the saved date back.
 */
function DateField({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string | null) => void }) {
  const today = localIsoDate(new Date());
  const [draft, setDraft] = useState(value ?? "");
  const focused = useRef(false);
  const lastKey = useRef(0);
  const committed = useRef(value ?? "");
  useEffect(() => {
    committed.current = value ?? "";
    if (!focused.current) setDraft(value ?? "");
  }, [value]);

  function commit(el: HTMLInputElement) {
    const v = el.value;
    // A half-typed date reads as "" with badInput: that is not a request to clear it.
    if (!isCommittableDate(v) || (v === "" && el.validity.badInput)) {
      setDraft(value ?? "");
      return;
    }
    if (v === committed.current) return;
    committed.current = v;
    onChange(v || null);
  }

  return (
    <div className={d.val}>
      <input
        type="date"
        className={`${d.input} ${d.date} ${draft ? "" : d.empty}`}
        aria-label={label}
        value={draft}
        min="1900-01-01"
        onFocus={() => (focused.current = true)}
        onKeyDown={(e) => {
          lastKey.current = performance.now();
          if (e.key === "Enter") {
            e.preventDefault();
            commit(e.currentTarget);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft(value ?? "");
            committed.current = value ?? "";
            e.currentTarget.blur();
          }
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          if (performance.now() - lastKey.current > 150) commit(e.target);
        }}
        onBlur={(e) => {
          focused.current = false;
          commit(e.currentTarget);
        }}
      />
      {value && (
        <>
          <span style={{ fontSize: 12, color: value < today ? "var(--negative)" : "var(--faint)" }}>{shortDate(value).split(" ")[0]}</span>
          <button className={d.clear} onClick={() => onChange(null)} aria-label={`Clear ${label.toLowerCase()}`}>
            <CloseIcon size={12} />
          </button>
        </>
      )}
    </div>
  );
}

function Labels({ labels, onChange }: { labels: string[]; onChange: (l: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const words = text
      .split(/[,\s]+/)
      .map((w) => w.replace(/^#/, "").trim().toLowerCase())
      .filter(Boolean);
    const next = [...labels];
    for (const w of words) if (!next.includes(w)) next.push(w.slice(0, 40));
    setText("");
    if (next.length !== labels.length) onChange(next);
  };
  return (
    <div className={`${d.val} ${d.labels}`}>
      {labels.map((l) => (
        <span key={l} className={d.lab}>
          {l}
          <button onClick={() => onChange(labels.filter((x) => x !== l))} aria-label={`Remove label ${l}`}>
            <CloseIcon size={10} />
          </button>
        </span>
      ))}
      <input
        className={`${d.input} ${d.labIn}`}
        aria-label="Add a label"
        placeholder={labels.length ? "Add" : "Add a label"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !text && labels.length) {
            onChange(labels.slice(0, -1));
          } else if (e.key === "Escape" && text) {
            e.preventDefault();
            e.stopPropagation();
            setText("");
          }
        }}
      />
    </div>
  );
}

function Links({ links, onChange }: { links: Task["links"]; onChange: (l: Task["links"]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    let url = text.trim();
    setText("");
    if (!url) return;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return;
      if (!links.some((l) => l.url === u.href)) onChange([...links, { url: u.href }]);
    } catch {
      // not a link; drop it
    }
  };
  return (
    <div className={d.sec}>
      <div className={d.sh}>Links</div>
      <div className={d.links}>
        {links.map((l) => (
          <div key={l.url} className={d.link}>
            <LinkIcon />
            {isHttpUrl(l.url) ? (
              <a href={l.url} target="_blank" rel="noopener noreferrer">
                {l.title || l.url.replace(/^https?:\/\//, "")}
              </a>
            ) : (
              <span className={d.badLink} title="Not an http(s) link, so it isn't clickable">
                {l.title || l.url}
              </span>
            )}
            <button className={d.clear} onClick={() => onChange(links.filter((x) => x.url !== l.url))} aria-label={`Remove link ${l.url}`}>
              <CloseIcon size={12} />
            </button>
          </div>
        ))}
        <input
          className={`${d.input} ${d.linkIn}`}
          aria-label="Add a link"
          placeholder="Paste a link and press Enter"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            } else if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
        />
      </div>
    </div>
  );
}

const FIELD_WORDS: Record<string, string> = {
  title: "title",
  description: "description",
  status: "status",
  priority: "priority",
  due: "due date",
  start: "start date",
  estimateMinutes: "estimate",
  labels: "labels",
  links: "links",
  assigneeUserId: "assignee",
  assigneeAgentKeyId: "assignee",
  parentId: "parent",
  kind: "kind",
  issueType: "issue type",
  severity: "severity",
  steps: "steps",
  sortOrder: "order",
};

/** "Robin set the due date to Fri 11 Dec" and friends. */
export function activityText(a: ActivityLine, meId: string | null): { who: string; what: string } {
  const who = a.actor.id && a.actor.id === meId && a.actor.type === "user" ? "You" : a.actor.type === "ai" ? "Jade" : (a.actor.name ?? (a.actor.type === "agent" ? "An agent" : "Someone"));
  if (a.undoOf) return { who, what: "undid a change" };
  if (a.action === "create") return { who, what: "created this" };
  if (a.action === "delete") return { who, what: "moved this to Trash" };
  if (a.action === "restore") return { who, what: "restored this" };
  const after = a.after ?? {};
  const fields = [...new Set(a.fields.filter((f) => f !== "number").map((f) => FIELD_WORDS[f] ?? f))];
  if (a.fields.length === 1 && a.fields[0] === "status") {
    const st = after.status as Status;
    return { who, what: st === "done" ? "completed this" : `set status to ${STATUS_LABEL[st]?.toLowerCase() ?? st}` };
  }
  if (a.fields.length === 1 && a.fields[0] === "due") {
    const v = after.due as string | null;
    return { who, what: v ? `set the due date to ${shortDate(v)}` : "removed the due date" };
  }
  if (a.fields.length === 1 && a.fields[0] === "priority") {
    return { who, what: `set priority to ${PRIORITY_LABEL[after.priority as Priority]?.toLowerCase() ?? after.priority}` };
  }
  if (a.fields.includes("projectId") || (fields.length === 0 && a.fields.includes("number"))) return { who, what: "moved this to another project" };
  if (fields.length === 0) return { who, what: "changed this" };
  const list = fields.length <= 2 ? fields.join(" and ") : `${fields.slice(0, -1).join(", ")} and ${fields[fields.length - 1]}`;
  return { who, what: `changed the ${list}` };
}

const when = (iso: string, today: string) => (localIsoDate(new Date(iso)) === today ? hhmm(iso) : dayMonth(new Date(iso)));

function Meta({ task: t }: { task: Task }) {
  const me = useJade((s) => s.me);
  const [lines, setLines] = useState<ActivityLine[] | null>(null);
  const [failed, setFailed] = useState(false);
  const today = localIsoDate(new Date());
  const temp = isTempId(t.id);

  // Fetch the history when the drawer opens and again shortly after each change.
  useEffect(() => {
    if (temp) return;
    let live = true;
    const timer = setTimeout(
      () => {
        taskActivity(t.id, 8)
          .then((r) => {
            if (!live) return;
            setLines(r.activity);
            setFailed(false);
          })
          .catch(() => live && setFailed(true));
      },
      lines ? 500 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // re-run when the task changes, not when lines do
  }, [t.id, t.updatedAt, temp]);

  return (
    <div className={d.meta}>
      <div>
        Created {dayMonth(new Date(t.createdAt))}, {hhmm(t.createdAt)} · Updated {when(t.updatedAt, today)}
      </div>
      <div className={d.act} aria-label="Latest activity">
        {temp && <div className={d.line}>Saving…</div>}
        {failed && !lines && <div className={d.line}>Couldn&apos;t load the history.</div>}
        {lines?.map((a) => {
          const x = activityText(a, me?.id ?? null);
          return (
            <div key={a.id} className={`${d.line} ${a.undoneAt ? d.undone : ""}`}>
              <span>
                <b>{x.who}</b> {x.what}
                {a.undoneAt ? " (undone)" : ""}
              </span>
              <span className={d.when}>{when(a.createdAt, today)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
