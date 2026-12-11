"use client";

import { type MemoryKind, MEMORY_TEXT_MAX, type Project, secretKind, splitMemoryDraft } from "@jade/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { ago } from "@/lib/agents";
import {
  archiveMemory,
  createMemory,
  keepMemory,
  listMemory,
  memoryMarkdown,
  memoryOps,
  rememberEntry,
  updateMemory,
  type MemoryView,
  type RememberResult,
} from "@/lib/api";
import { copyText, evidenceBits, groupByKind, KIND_HINT, KIND_ONE, KIND_TITLE, KINDS, landed, memoryErrorText, memoryWrite, sourceName } from "@/lib/memory";
import { store, useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { useNow } from "@/lib/useNow";
import { ChevronDown, CopyIcon, PlusIcon, SearchIcon } from "./Icons";
import { ProjectTabs } from "./ProjectTabs";
import { ViewHeader } from "./ViewHeader";
import m from "./memory.module.css";

/**
 * A project's Memory (Task 24, spec Part A): what every agent on the project reads before it starts. Grouped by
 * kind (rules first), searchable, each entry with who wrote it, where it came from and how old it is; edited in
 * place, archived, every change with Undo. Import splits a pasted CLAUDE.md into drafts a person confirms; Copy as
 * CLAUDE.md exports the active entries.
 */

export const COMPOSER_ID = "memory-composer";

function openTask(ref: string) {
  const t = Object.values(store.getState().tasks).find((x) => x.ref === ref);
  if (t) ui.getState().openDrawer(t.id);
}

/** Reloads a project's entries when the key, the search, the filter or any memory change says so. */
function useEntries(projectKey: string, q: string, filter: "current" | "archived") {
  const rev = useJade((s) => s.memoryRev);
  const [entries, setEntries] = useState<MemoryView[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    const t = setTimeout(
      () => {
        listMemory(projectKey, { q: q.trim() || undefined, status: filter }, ctl.signal)
          .then((r) => {
            setEntries(r.entries);
            setFailed(false);
          })
          .catch((e) => {
            if ((e as Error).name !== "AbortError") setFailed(true);
          });
      },
      q ? 180 : 0,
    );
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [projectKey, q, filter, rev]);
  return { entries, failed };
}

export function MemoryPage({ project }: { project: Project }) {
  const role = useJade((s) => s.role);
  const canWrite = role !== "viewer";
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"current" | "archived">("current");
  const [importing, setImporting] = useState(false);
  const { entries, failed } = useEntries(project.key, q, filter);
  // Counts for the header come from the unfiltered list (the search box narrows only the rows).
  const { entries: all } = useEntries(project.key, "", "current");
  const now = useNow();
  const groups = useMemo(() => (entries && !q ? groupByKind(entries) : null), [entries, q]);
  // Entries past their review date still go to agents (last, as unconfirmed), so they count here.
  const active = all?.filter((e) => e.status === "active").length ?? null;
  const waiting = all?.filter((e) => e.status === "needs_review" || e.stale || e.similar.length > 0).length ?? 0;

  useEffect(() => {
    document.title = `Jade · ${project.name} · Memory`;
  }, [project.name]);

  async function copyMd() {
    try {
      const ok = await copyText(await memoryMarkdown(project.key));
      ui.getState().showToast(ok ? { lead: "Copied as CLAUDE.md" } : { lead: "Your browser didn't allow copying.", tone: "error" });
    } catch (e) {
      ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
    }
  }

  const finding =
    active === null ? (
      " "
    ) : active === 0 && waiting === 0 ? (
      "Nothing saved yet. Agents read this before every task in this project."
    ) : (
      <>
        Agents read {active === 1 ? "this entry" : `these ${active} entries`} before every task in {project.name}.
        {waiting > 0 && (
          <>
            {" "}
            <span className={m.waitText}>{waiting} {waiting === 1 ? "waits" : "wait"} for you.</span>
          </>
        )}
      </>
    );

  return (
    <>
      <ViewHeader
        title={project.name}
        sub={`${project.key} · Memory`}
        finding={finding}
        tabs={<ProjectTabs projectKey={project.key} on="memory" memoryCount={all?.length ?? null} />}
        actions={
          <>
            {canWrite && (
              <button className="btn" onClick={() => setImporting((x) => !x)} aria-expanded={importing}>
                Import
              </button>
            )}
            <button className="btn" onClick={() => void copyMd()} title="Copy the active entries as Markdown for a CLAUDE.md or AGENTS.md">
              <CopyIcon size={13} />
              <span className={m.hidePhone}>Copy as CLAUDE.md</span>
              <span className={m.showPhone}>Copy</span>
            </button>
            {canWrite && (
              <button
                className="btn primary"
                aria-label="New entry"
                onClick={() => {
                  const el = document.getElementById(COMPOSER_ID);
                  el?.focus();
                  el?.scrollIntoView({ block: "center", behavior: "smooth" });
                }}
              >
                <PlusIcon />
                <span className={m.hidePhone}>New entry</span>
              </button>
            )}
          </>
        }
      />
      {canWrite && <Composer project={project} />}
      {importing && <ImportPanel project={project} onClose={() => setImporting(false)} />}
      <div className={m.toolbar}>
        <label className={m.search}>
          <SearchIcon size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memory" aria-label="Search memory" onKeyDown={(e) => {
              if (e.key === "Escape" && q) {
                e.preventDefault();
                setQ("");
              }
            }} />
        </label>
        <div className={m.seg} role="group" aria-label="Which entries">
          {(["current", "archived"] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "current" ? "Current" : "Archived"}
            </button>
          ))}
        </div>
      </div>
      {failed && !entries && <div className={m.empty}>Couldn&apos;t load this project&apos;s memory. Check your connection and try again.</div>}
      {entries && entries.length === 0 && (
        <div className={m.empty}>
          {q ? (
            <>Nothing matches “{q}”.</>
          ) : filter === "archived" ? (
            <>Nothing archived. Entries that are forgotten or replaced are kept here.</>
          ) : (
            <>
              <b>No memory yet.</b> Add what every agent on {project.name} should know: the rules, decisions and why, gotchas that cost
              time, where things are. Agents add to it as they work{canWrite ? ", or import your CLAUDE.md" : ""}.
            </>
          )}
        </div>
      )}
      {entries && entries.length > 0 && groups && (
        <div data-testid="memory-list">
          {groups.map((g) => (
            <section key={g.kind} aria-label={KIND_TITLE[g.kind]}>
              <div className={m.grp}>
                {KIND_TITLE[g.kind]} <span className={m.c}>{g.entries.length}</span>
              </div>
              <div className={m.rows}>
                {g.entries.map((e) => (
                  <EntryRow key={e.id} e={e} now={now} canWrite={canWrite} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {entries && entries.length > 0 && !groups && (
        <div className={m.rows} style={{ marginTop: 16 }} data-testid="memory-list">
          {entries.map((e) => (
            <EntryRow key={e.id} e={e} now={now} canWrite={canWrite} showKind />
          ))}
        </div>
      )}
      <p className={m.foot}>
        Agents get the active entries with every task (rules first, about 1,500 words), and search the rest with <code>get_memory</code>. Facts and
        locations ask to be checked after 60 days, gotchas after 90; until you keep them, agents see them last, marked unconfirmed. Also as Markdown at <code>/api/v1/projects/{project.key}/memory.md</code>.
      </p>
    </>
  );
}

/* ---------- one entry ---------- */

/** An entry: its text, then who wrote it, where it came from and its age, with Keep / Edit / Archive. */
export function EntryRow({
  e,
  now,
  canWrite,
  showKind,
  why,
  review,
}: {
  e: MemoryView;
  /** ms, from useNow. */
  now: number;
  canWrite: boolean;
  /** Search results and Needs review mix kinds: name each one. */
  showKind?: boolean;
  /** Needs review: the reasons, in words. */
  why?: React.ReactNode;
  /** Needs review: Keep / Update / Archive always shown, Update = edit then keep. */
  review?: boolean;
}) {
  const me = useJade((s) => s.me);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(e.text);
  const [kind, setKind] = useState<MemoryKind>(e.kind);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) {
      setDraft(e.text);
      setKind(e.kind);
    }
  }, [e.text, e.kind, editing]);
  useEffect(() => {
    if (editing) {
      box.current?.focus();
      box.current?.setSelectionRange(box.current.value.length, box.current.value.length);
    }
  }, [editing]);

  const live = e.status === "active" || e.status === "needs_review";
  const waits = e.status === "needs_review" || e.stale || e.similar.length > 0;
  const bits = evidenceBits(e);
  const agent = e.source.type === "agent";

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  const keep = () => run(() => memoryWrite(() => keepMemory(e.id), () => (e.status === "archived" ? "Restored" : "Kept")));
  const archive = () => run(() => memoryWrite(() => archiveMemory(e.id), () => "Archived"));
  async function save() {
    const text = draft.replace(/\s+/g, " ").trim();
    if (!text || text.length > MEMORY_TEXT_MAX) return;
    if (text === e.text && kind === e.kind) {
      if (review) await keep();
      setEditing(false);
      return;
    }
    setBusy(true);
    const r = review
      ? await memoryWrite(
          () => memoryOps([{ op: "memory.update", id: e.id, patch: { text, kind } }, { op: "memory.keep", id: e.id }]),
          () => "Updated and kept",
        )
      : await memoryWrite(() => updateMemory(e.id, { text, kind }), () => "Updated");
    setBusy(false);
    if (r) setEditing(false);
  }

  return (
    <div className={`${m.entry} ${live ? "" : m.gone}`} data-testid="memory-entry" data-kind={e.kind}>
      {editing ? (
        <div className={m.editBox}>
          <textarea
            ref={box}
            aria-label="Entry text"
            value={draft}
            maxLength={MEMORY_TEXT_MAX + 50}
            onChange={(x) => setDraft(x.target.value)}
            onKeyDown={(x) => {
              if (x.key === "Enter" && !x.shiftKey) {
                x.preventDefault();
                void save();
              } else if (x.key === "Escape") {
                x.preventDefault();
                x.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <div className={m.editBar}>
            <KindPicker value={kind} onChange={setKind} />
            <span className={`${m.count} ${draft.trim().length > MEMORY_TEXT_MAX ? m.over : ""}`}>
              {draft.trim().length}/{MEMORY_TEXT_MAX}
            </span>
            <span className={m.sp} />
            <button className={m.act} onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className={`${m.act} ${m.strong}`} disabled={busy || !draft.trim() || draft.trim().length > MEMORY_TEXT_MAX} onClick={() => void save()}>
              {review ? "Save and keep" : "Save"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className={m.text}>{e.text}</div>
          <div className={m.meta}>
            {showKind && <span>{KIND_ONE[e.kind]}</span>}
            <span className={m.who}>
              <span className={`av ${agent ? "c" : "y"}`}>{(e.source.name[0] ?? "?").toUpperCase()}</span>
              {sourceName(e, me?.id ?? null)}
            </span>
            {bits.length > 0 && (
              <span>
                from{" "}
                {bits.map((b, i) => (
                  <span key={b.href}>
                    {i > 0 && " · "}
                    {b.task ? (
                      <a
                        className={`${m.ev} ${m.ref}`}
                        href={b.href}
                        onClick={(x) => {
                          x.preventDefault();
                          openTask(b.label);
                        }}
                      >
                        {b.label}
                      </a>
                    ) : (
                      <a className={m.ev} href={b.href} target="_blank" rel="noopener noreferrer">
                        {b.label}
                      </a>
                    )}
                  </span>
                ))}
              </span>
            )}
            <span title={new Date(e.createdAt).toLocaleString()}>{ago(e.createdAt, now)}</span>
            {e.status === "needs_review" && <span className={`${m.badge} ${m.wait}`}>{e.kind === "rule" && agent ? "Rule waiting for approval" : "Waiting for review"}</span>}
            {e.stale && <span className={`${m.badge} ${m.wait}`}>Due for review</span>}
            {e.similar.length > 0 && live && !review && <span className={`${m.badge} ${m.dup}`}>Possible duplicate</span>}
            {e.status === "archived" && <span>Archived{e.statusReason ? `: ${e.statusReason}` : ""}</span>}
            {e.status === "superseded" && <span>Replaced{e.statusReason ? `: ${e.statusReason}` : ""}</span>}
          </div>
          {why && <div className={m.why}>{why}</div>}
          {canWrite && (
            <div className={`${m.acts} ${review ? m.shown : ""}`}>
              {live && (waits || review) && (
                <button className={`${m.act} ${review ? m.strong : ""}`} disabled={busy} onClick={() => void keep()}>
                  Keep
                </button>
              )}
              {live && (
                <button className={m.act} disabled={busy} onClick={() => setEditing(true)}>
                  {review ? "Update" : "Edit"}
                </button>
              )}
              {live && (
                <button className={m.act} disabled={busy} onClick={() => void archive()}>
                  Archive
                </button>
              )}
              {e.status === "archived" && (
                <button className={m.act} disabled={busy} onClick={() => void keep()}>
                  Restore
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function KindPicker({ value, onChange, label = "Kind" }: { value: MemoryKind; onChange: (k: MemoryKind) => void; label?: string }) {
  return (
    <label className={m.kind} title={KIND_HINT[value]}>
      {KIND_ONE[value]}
      <ChevronDown size={12} />
      <select aria-label={label} value={value} onChange={(x) => onChange(x.target.value as MemoryKind)}>
        {KINDS.map((k) => (
          <option key={k} value={k}>
            {KIND_ONE[k]}: {KIND_HINT[k]}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ---------- add one ---------- */

function Composer({ project }: { project: Project }) {
  const [kind, setKind] = useState<MemoryKind>("rule");
  const [text, setText] = useState("");
  const [similar, setSimilar] = useState<RememberResult["similar"] | null>(null);
  const [busy, setBusy] = useState(false);
  const len = text.trim().length;
  const secret = secretKind(text);

  /** Saves, or (when a similar entry exists) shows it and waits for "Save anyway". */
  async function save(allowSimilar = false) {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || clean.length > MEMORY_TEXT_MAX || busy || secretKind(clean)) return;
    setBusy(true);
    try {
      const res = await rememberEntry(project.key, { kind, text: clean, allowSimilar });
      if (!res.saved) {
        setSimilar(res.similar);
        return;
      }
      setText("");
      setSimilar(null);
      landed(`Saved ${KIND_ONE[res.entry.kind].toLowerCase()}`, res.groupId);
    } catch (e) {
      ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={m.composer}>
      <div className={m.cRow}>
        <KindPicker value={kind} onChange={setKind} label="Kind of entry" />
        <span className={m.divider} />
        <input
          id={COMPOSER_ID}
          value={text}
          placeholder="What should agents know?"
          aria-label="New memory entry"
          maxLength={MEMORY_TEXT_MAX + 50}
          onChange={(x) => {
            setText(x.target.value);
            setSimilar(null);
          }}
          onKeyDown={(x) => {
            if (x.key === "Enter") {
              x.preventDefault();
              void save();
            } else if (x.key === "Escape" && text) {
              x.preventDefault();
              setText("");
              setSimilar(null);
            }
          }}
        />
        {len > 400 && <span className={`${m.count} ${len > MEMORY_TEXT_MAX ? m.over : ""}`}>{MEMORY_TEXT_MAX - len}</span>}
      </div>
      {similar && similar.length > 0 && (
        <div className={m.cNote} role="status">
          <span>
            Already saved: <q>{similar[0]!.text}</q>
          </span>
          <button className={m.act} onClick={() => void save(true)}>
            Save anyway
          </button>
          <button className={m.act} onClick={() => setSimilar(null)}>
            Cancel
          </button>
        </div>
      )}
      {secret && (
        <div className={m.cNote} role="alert">
          That looks like a {secret}. Jade never stores secrets: say where it lives instead.
        </div>
      )}
    </div>
  );
}

/* ---------- Import ---------- */

interface Draft {
  kind: MemoryKind;
  text: string;
  heading: string | null;
  on: boolean;
  secret: string | null;
}

/**
 * Paste a CLAUDE.md, AGENTS.md or README section: it is split by headings and bullets into drafts (each with a
 * guessed kind), deterministically, in the browser. Nothing is saved until the person picks and saves; text that
 * looks like a key or token is left out.
 */
function ImportPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const picked = drafts?.filter((d) => d.on && d.text.trim() && d.text.trim().length <= MEMORY_TEXT_MAX && !d.secret) ?? [];

  const split = () => {
    const out = splitMemoryDraft(text).map((d) => {
      const secret = secretKind(d.text);
      return { ...d, on: !secret, secret };
    });
    setDrafts(out);
  };
  const set = (i: number, patch: Partial<Draft>) =>
    setDrafts((ds) =>
      ds!.map((d, j) => {
        if (j !== i) return d;
        const next = { ...d, ...patch };
        if (patch.text !== undefined) next.secret = secretKind(patch.text);
        return next;
      }),
    );

  async function save() {
    if (!picked.length) return;
    setBusy(true);
    const list = picked.slice(0, 200).map((d) => ({ kind: d.kind, text: d.text.replace(/\s+/g, " ").trim() }));
    const r = await memoryWrite(() => createMemory(project.id, list), () => `Saved ${list.length} ${list.length === 1 ? "entry" : "entries"}`);
    setBusy(false);
    if (r) onClose();
  }

  return (
    <div className={m.panel} data-testid="memory-import">
      <h2>Import</h2>
      <p>Paste a CLAUDE.md, AGENTS.md or README section. Jade splits it by headings and bullets into entries and guesses each kind; check them before you save.</p>
      {!drafts ? (
        <>
          <textarea className={m.paste} aria-label="Text to import" value={text} onChange={(x) => setText(x.target.value)} placeholder={"## Rules\n- Never push to main; open a pull request.\n\n## Where things are\n- Deploy: infra/deploy.sh"} />
          <div className={m.panelFoot}>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" disabled={!text.trim()} onClick={split}>
              Split into entries
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={m.drafts}>
            {drafts.length === 0 && <p style={{ padding: "10px 0" }}>Nothing to import in that text.</p>}
            {drafts.map((d, i) => (
              <div key={i} className={`${m.draft} ${d.on ? "" : m.off}`} data-testid="memory-draft">
                <input type="checkbox" checked={d.on} disabled={!!d.secret} aria-label={`Import “${d.text.slice(0, 40)}”`} onChange={(x) => set(i, { on: x.target.checked })} />
                <KindPicker value={d.kind} onChange={(k) => set(i, { kind: k })} label={`Kind of “${d.text.slice(0, 40)}”`} />
                <textarea aria-label="Entry text" value={d.text} onChange={(x) => set(i, { text: x.target.value })} />
                {(d.secret || d.heading || d.text.trim().length > MEMORY_TEXT_MAX) && (
                  <div className={`${m.dmeta} ${d.secret || d.text.trim().length > MEMORY_TEXT_MAX ? m.bad : ""}`}>
                    {d.secret
                      ? `Left out: looks like a ${d.secret}.`
                      : d.text.trim().length > MEMORY_TEXT_MAX
                        ? `Too long: ${d.text.trim().length}/${MEMORY_TEXT_MAX}.`
                        : `Under “${d.heading}”`}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className={m.panelFoot}>
            <span className={m.sp}>
              {picked.length} of {drafts.length} selected
            </span>
            <button className="btn" onClick={() => setDrafts(null)}>
              Back
            </button>
            <button className="btn primary" disabled={!picked.length || busy} onClick={() => void save()}>
              Save {picked.length} {picked.length === 1 ? "entry" : "entries"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
