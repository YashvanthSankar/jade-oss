"use client";

import { billingErrorText, isPlanLimit } from "@/lib/billing";
import { UpgradeLink } from "@/components/UpgradeLink";
import type { Project } from "@jade/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CLAUDE_MD_SNIPPET, CLIENTS, accessLabel, ago, apiOrigin, canSeeLabel, clientSnippet, setupSnippets, snippetProjectKey, type ClientId } from "@/lib/agents";
import { Art } from "@/components/ui/Art";
import { StateGlyph } from "@/components/ui/StateGlyph";
import k from "./agentKeys.module.css";
import { agentHistory, ApiError, createAgent, listAgents, listAssignable, revokeAgent, updateAgent, type AgentKeyView, type KeyHistory, type Scope } from "@/lib/api";
import { keyEditLines } from "@/lib/trash";
import { useEscGuard } from "@/lib/escape";
import { projectColor, sidebarProjects } from "@/lib/derive";
import { store, useJade } from "@/lib/store";
import { useNow } from "@/lib/useNow";
import { useWorking } from "@/lib/useWorking";
import { CopyIcon, PlusIcon, TickIcon } from "@/components/Icons";
import p from "@/components/pages.module.css";
import v from "@/app/(app)/view.module.css";

/**
 * Agents (Ruling 35): API keys for the coding agents that work in your projects. Create one (name,
 * projects, access), see it ONCE with copy buttons and ready-made setup lines, edit its name, projects or
 * access later (Ruling 47), revoke with a confirm, and see which agents are working right now (a write in
 * the last 5 minutes). Each row says what the key can see right now. A key can be for chosen projects or for
 * all the projects its creator can see, including ones made later (Task 17b).
 */

const REACH: { id: "pick" | "all"; label: string }[] = [
  { id: "pick", label: "Chosen projects" },
  { id: "all", label: "All projects" },
];

const ACCESS: { id: "rw" | "r"; label: string; scopes: Scope[] }[] = [
  { id: "rw", label: "Read and write", scopes: ["tasks:read", "tasks:write"] },
  { id: "r", label: "Read only", scopes: ["tasks:read"] },
];

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied(null);
    }
  }, []);
  return { copied, copy };
}

function CopyButton({ id, text, label, copier }: { id: string; text: string; label: string; copier: ReturnType<typeof useCopy> }) {
  const done = copier.copied === id;
  return (
    <button type="button" className={p.copy} onClick={() => void copier.copy(id, text)} aria-label={done ? `${label} copied` : `Copy ${label}`}>
      {done ? <TickIcon size={12} /> : <CopyIcon size={13} />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** The key's access choice, from its scopes: anything that can write counts as "Read and write". */
const accessOf = (scopes: Scope[]): "rw" | "r" => (scopes.includes("tasks:write") ? "rw" : "r");
const sameIds = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * The key form (Ruling 47): creates a key, or with `editing` changes one (name, projects, access) with the same
 * design. An edit sends only what changed; the access choice is sent only when touched, so other scopes stay.
 * A key's projects that aren't offered here but that this person can see (archived ones, the Inbox) are kept as they
 * are. Ones this person can't see at all can't be sent back, so changing the projects drops them (the form says so).
 */
function KeyPanel({
  projects,
  visible,
  editing,
  initialName,
  meId,
  onCancel,
  onCreated,
  onSaved,
}: {
  projects: Project[];
  /** The signed-in person: a key someone else made is described as theirs. */
  meId: string | null;
  /** Every project this person can see, archived included. */
  visible: Record<string, Project>;
  editing?: AgentKeyView;
  /** A new key's name to start from (the first-run picker's client). */
  initialName?: string;
  onCancel: () => void;
  onCreated?: (key: string, agent: AgentKeyView) => void;
  onSaved?: (agent: AgentKeyView) => void;
}) {
  const offered = useMemo(() => new Set(projects.map((pr) => pr.id)), [projects]);
  const initial = useMemo(
    () => (editing ? new Set(editing.projectIds.filter((id) => offered.has(id))) : new Set(projects.length === 1 ? [projects[0]!.id] : [])),
    [editing, offered, projects],
  );
  const [name, setName] = useState(editing?.name ?? initialName ?? "");
  const [reach, setReach] = useState<"pick" | "all">(editing?.allProjects ? "all" : "pick");
  const [picked, setPicked] = useState<Set<string>>(initial);
  const [access, setAccess] = useState<"rw" | "r">(editing ? accessOf(editing.scopes) : "rw");
  const [accessTouched, setAccessTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // Esc cancels the form (it never leaves Settings with it half filled).
  useEscGuard(true, onCancel);
  useEffect(() => nameRef.current?.focus(), []);
  const scopes = ACCESS.find((a) => a.id === access)!.scopes;
  const kept = editing ? editing.projectIds.filter((pid) => !offered.has(pid) && visible[pid]) : [];
  // The server never sends the ids of projects this person can't see, only how many there are.
  const unseen = editing ? editing.hiddenProjectCount + editing.projectIds.filter((pid) => !visible[pid]).length : 0;
  const wasAll = !!editing?.allProjects;
  const projectChange =
    reach === "all"
      ? wasAll
        ? {}
        : { allProjects: true }
      : wasAll || !sameIds(picked, initial)
        ? { allProjects: false, projectIds: [...picked, ...kept] }
        : {};
  const changes = editing
    ? {
        ...(name.trim() !== editing.name ? { name: name.trim() } : {}),
        ...projectChange,
        ...(accessTouched && access !== accessOf(editing.scopes) ? { scopes } : {}),
      }
    : null;
  const ok = name.trim().length > 0 && (reach === "all" || picked.size > 0) && (!changes || Object.keys(changes).length > 0);
  const id = editing ? `edit-${editing.keyId}` : "agent";

  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (editing && changes) {
        const r = await updateAgent(editing.keyId, changes);
        onSaved?.(r.agent);
      } else {
        const r = await createAgent(reach === "all" ? { name: name.trim(), allProjects: true, scopes } : { name: name.trim(), projectIds: [...picked], scopes });
        onCreated?.(r.key, r.agent);
      }
    } catch (e) {
      const verb = editing ? "save the key" : "create the key";
      setUpgrade(isPlanLimit(e));
      setError(
        billingErrorText(e) ??
        (e instanceof ApiError && e.status === 403
          ? "Viewers can't manage agent keys."
          : e instanceof ApiError && e.status === 404
            ? editing
              ? "That key or one of its projects is gone. Reload the page."
              : "One of those projects is gone. Reload the page."
            : e instanceof ApiError && e.status === 409
              ? "This key was revoked. It can't be edited."
              : e instanceof ApiError && e.status === 0
                ? "Couldn't reach Jade. Try again."
                : `Couldn't ${verb}. Try again.`),
      );
      setBusy(false);
    }
  };

  return (
    <form
      className={p.panel}
      aria-label={editing ? `Edit ${editing.name}` : "New agent key"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2>{editing ? `Edit ${editing.name}` : "New agent key"}</h2>
      {editing && <p className={p.help} style={{ margin: "-4px 0 8px" }}>The key itself doesn&apos;t change. The agent gets the new access on its next request.</p>}
      <div className={p.row}>
        <div>
          <label className={p.label} htmlFor={`${id}-name`}>
            Name
          </label>
          <div className={p.desc}>Who uses it, so you can tell agents apart.</div>
        </div>
        <div className={p.ctrl}>
          <input id={`${id}-name`} ref={nameRef} className={p.input} value={name} maxLength={100} placeholder="Claude · orbit-app" onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label} id={`${id}-projects`}>
            Projects
          </div>
          <div className={p.desc}>What the agent can see and change.</div>
        </div>
        <div className={p.ctrl}>
          <div className={p.seg} role="radiogroup" aria-label="Which projects">
            {REACH.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={reach === r.id} onClick={() => setReach(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
          {reach === "all" ? (
            <div className={p.help} data-testid="all-projects-help">
              Every project {editing && editing.createdBy !== meId ? "its creator" : "you"} can see, including ones made later. A project {editing && editing.createdBy !== meId ? "they lose" : "you lose"} access to drops out.
            </div>
          ) : (
            <>
              {unseen > 0 && (
                <div className={p.help}>
                  This key also has {unseen === 1 ? "a project" : `${unseen} projects`} you can&apos;t see. Changing the projects here removes {unseen === 1 ? "it" : "them"}.
                </div>
              )}
              {projects.length === 0 ? (
                <div className={p.help}>Create a project first.</div>
              ) : (
                <div className={p.checks} role="group" aria-labelledby={`${id}-projects`}>
                  {projects.map((pr) => (
                    <label key={pr.id} className={p.check}>
                      <input
                        type="checkbox"
                        checked={picked.has(pr.id)}
                        onChange={(e) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (e.target.checked) next.add(pr.id);
                            else next.delete(pr.id);
                            return next;
                          })
                        }
                      />
                      <span className="dot" style={{ background: projectColor(pr.color) }} />
                      {pr.name}
                      <span className="mono">{pr.key}</span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label} id={`${id}-access`}>
            Access
          </div>
          <div className={p.desc}>Read only agents can look but not change anything.</div>
        </div>
        <div className={p.ctrl}>
          <div className={p.seg} role="radiogroup" aria-labelledby={`${id}-access`}>
            {ACCESS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={access === a.id}
                onClick={() => {
                  setAccess(a.id);
                  setAccessTouched(true);
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className={p.foot}>
        {error && (
          <span className={p.err} role="alert">
            {error}
            <UpgradeLink show={upgrade} />
          </span>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!ok || busy}>
          {editing ? (busy ? "Saving…" : "Save changes") : busy ? "Creating…" : "Create key"}
        </button>
      </div>
    </form>
  );
}

/** The new key, shown once. It lives only in this component's state and is dropped on Done. */
function Reveal({ secret, agent, client: first = "claude", onDone }: { secret: string; agent: AgentKeyView; client?: ClientId; onDone: () => void }) {
  const copier = useCopy();
  // Shown once: Esc never dismisses it (nor leaves Settings). Only "I've copied it" does.
  const doneRef = useRef<HTMLButtonElement>(null);
  useEscGuard(true, () => doneRef.current?.focus());
  const [client, setClient] = useState<ClientId>(first);
  const origin = typeof window === "undefined" ? "" : apiOrigin(window.location);
  const snippets = setupSnippets(origin, secret, snippetProjectKey(agent.canSee), agent.scopes);
  const writeAccess = agent.scopes.includes("tasks:write");
  const setup = clientSnippet(client, origin, secret);
  const label = CLIENTS.find((c) => c.id === client)!.label;
  return (
    <section className={p.reveal} aria-label="Your new key">
      <div className={p.revealHead}>
        <TickIcon />
        <div>
          <b>Key created for {agent.name}.</b>
          <p>Copy it now. Jade keeps only a fingerprint of it, so it won&apos;t be shown again.</p>
        </div>
      </div>
      <div className={p.secret}>
        <code data-testid="agent-key">{secret}</code>
        <CopyButton id="key" text={secret} label="key" copier={copier} />
      </div>
      <ClientPicker value={client} onChange={setClient} />
      <div className={p.snip}>
        <div className={p.snipHead}>
          <span>
            Connect {label} ({setup.where.charAt(0).toLowerCase() + setup.where.slice(1)})
          </span>
          <CopyButton id={client} text={setup.text} label={client === "claude" ? "Claude Code command" : `${label} setup`} copier={copier} />
        </div>
        <pre>{setup.text}</pre>
      </div>
      <div className={p.snip}>
        <div className={p.snipHead}>
          <span>{writeAccess ? "Or call the API: add a task" : "Or call the API: list its tasks"}</span>
          <CopyButton id="curl" text={snippets.curl} label="curl example" copier={copier} />
        </div>
        <pre>{snippets.curl}</pre>
      </div>
      <div className={p.foot}>
        <button type="button" className="btn primary" onClick={onDone} ref={doneRef}>
          I&apos;ve copied it
        </button>
      </div>
    </section>
  );
}

/**
 * The CLAUDE.md lines that make a repo's Claude Code session work from Jade (Ruling 42). Holds no
 * key, so it is shown all the time, not only when a key is made.
 */
function RepoSnippet() {
  const copier = useCopy();
  return (
    <section className={p.section} aria-label="Add to the repo's CLAUDE.md">
      <div className={p.group}>Give agents work</div>
      <p className={p.desc} style={{ marginTop: 12, maxWidth: 620 }}>
        Add this to the repo&apos;s CLAUDE.md. When asked, or when it has nothing else to do, Claude Code takes its next task, shows here as working on it,
        and finishes it or hands it back with a note. To give it a task, pick it as the assignee, or type @ and its name in quick-add.
      </p>
      <div className={p.snip}>
        <div className={p.snipHead}>
          <span>CLAUDE.md</span>
          <CopyButton id="claude-md" text={CLAUDE_MD_SNIPPET} label="CLAUDE.md snippet" copier={copier} />
        </div>
        <pre data-testid="claude-md-snippet">{CLAUDE_MD_SNIPPET}</pre>
      </div>
    </section>
  );
}

function KeyRow({
  k,
  meId,
  projects,
  now,
  working,
  editing,
  onEdit,
  onRevoked,
}: {
  k: AgentKeyView;
  meId: string | null;
  projects: Record<string, Project>;
  now: number;
  working: boolean;
  editing: boolean;
  onEdit: () => void;
  onRevoked: () => void;
}) {
  const events = useJade((st) => st.agentEvents[k.keyId]);
  const [history, setHistory] = useState(false);
  const [asking, setAsking] = useState(false);
  useEscGuard(asking, () => setAsking(false));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = events?.[0];
  const revoked = !!k.revokedAt;
  // What the key reaches right now (Ruling 47), not just what it was given: a project its creator lost drops out.
  const reach = k.canSee.map((c) => ({ ...c, project: projects[c.id] }));

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      await revokeAgent(k.keyId);
      setAsking(false);
      onRevoked();
    } catch {
      setError("Couldn't revoke. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const historyBtn = (
    <button type="button" className={p.textbtn} onClick={() => setHistory((x) => !x)} aria-label={`History of ${k.name}`} aria-expanded={history}>
      History
    </button>
  );

  return (
    <>
      <tr className={revoked ? p.muted : ""} data-key={k.keyId}>
        <td>
          <div className={p.name}>
            {working ? <span className="live" aria-label="Working now" /> : <span className={p.idle} />}
            {k.name}
          </div>
          <div className={p.sub}>
            {revoked ? (
              `Revoked ${ago(k.revokedAt, now).toLowerCase()}`
            ) : latest ? (
              <>
                {working ? "Working · " : ""}
                {latest.verb} {latest.ref && <span className="mono">{latest.ref}</span>} · {ago(latest.at, now).toLowerCase()}
              </>
            ) : (
              "No changes yet"
            )}
          </div>
          <div className={p.phoneMeta}>
            {canSeeLabel(k, meId)} · {accessLabel(k.scopes)} · used {ago(k.lastUsedAt, now).toLowerCase()}
          </div>
        </td>
        <td>
          {k.allProjects && !revoked && (
            <div className={p.allProjs} data-testid="all-projects">
              {k.createdBy && k.createdBy !== meId ? "All its creator's projects" : "All your projects"}
            </div>
          )}
          <div className={p.projs} data-testid="can-see" aria-label={canSeeLabel(k, meId)}>
            {reach.length === 0 ? (
              <span className={p.sub}>{revoked ? "—" : "No projects"}</span>
            ) : (
              reach.map((r) => (
                <span key={r.id} className={p.proj} title={r.project?.name ?? r.key}>
                  <span className="dot" style={{ background: r.project ? projectColor(r.project.color) : "var(--faint)" }} />
                  {r.key}
                </span>
              ))
            )}
          </div>
        </td>
        <td>
          <div>{accessLabel(k.scopes)}</div>
          <div className={p.scopes} data-testid="scopes">
            {k.scopes.join(" ")}
          </div>
        </td>
        <td>{ago(k.lastUsedAt, now)}</td>
        <td>
          {revoked ? (
            <div className={p.rowActions}>{historyBtn}</div>
          ) : asking ? (
            <div className={p.ask} role="group" aria-label={`Revoke ${k.name}`}>
              <span>Revoke? It stops working at once.</span>
              <button type="button" className={`btn ${p.dangerBtn}`} onClick={() => void revoke()} disabled={busy}>
                {busy ? "Revoking…" : "Revoke"}
              </button>
              <button type="button" className="btn" onClick={() => setAsking(false)} disabled={busy}>
                Cancel
              </button>
            </div>
          ) : (
            <div className={p.rowActions}>
              {historyBtn}
              <button type="button" className={p.textbtn} onClick={onEdit} aria-label={`Edit ${k.name}`} aria-expanded={editing} disabled={editing}>
                Edit
              </button>
              <button type="button" className={p.revoke} onClick={() => setAsking(true)} aria-label={`Revoke ${k.name}`}>
                Revoke
              </button>
            </div>
          )}
          {error && (
            <div className={p.err} role="alert">
              {error}
            </div>
          )}
        </td>
      </tr>
      {history && (
        <tr className={p.historyRow} data-history={k.keyId}>
          <td colSpan={5}>
            <KeyHistoryList keyId={k.keyId} name={k.name} now={now} meId={meId} />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * A key's History (Task 28): every edit of its name, projects or scopes, newest first, who made it and when, with its
 * creation and revocation. Read-only; it loads when opened.
 */
function KeyHistoryList({ keyId, name, now, meId }: { keyId: string; name: string; now: number; meId: string | null }) {
  const [h, setH] = useState<KeyHistory | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    agentHistory(keyId)
      .then((r) => live && setH(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [keyId]);
  const who = (by: { id: string | null; name: string } | null) => (!by ? "Someone" : by.id && by.id === meId ? "You" : by.name);
  const when = (at: string) => `${ago(at, now)} · ${new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
  if (failed) return <div className={p.err}>Couldn&apos;t load this key&apos;s history. Try again.</div>;
  if (!h) return <div className={p.historyNote}>Loading…</div>;
  return (
    <section className={p.history} aria-label={`History of ${name}`}>
      <ol>
        {h.revokedAt && (
          <li>
            <div className={p.historyWhat}>Revoked</div>
            <div className={p.historyWhen}>{when(h.revokedAt)}</div>
          </li>
        )}
        {h.edits.map((e, i) => (
          <li key={`${e.at}-${i}`} data-testid="key-edit">
            <div className={p.historyWhat}>
              {keyEditLines(e.changes).map((line) => (
                <div key={line}>{line}</div>
              ))}
            </div>
            <div className={p.historyWhen}>
              {who(e.by)} · {when(e.at)}
            </div>
          </li>
        ))}
        <li>
          <div className={p.historyWhat}>Created</div>
          <div className={p.historyWhen}>
            {who(h.created.by)} · {when(h.created.at)}
          </div>
        </li>
      </ol>
      {h.edits.length === 0 && <div className={p.historyNote}>No edits since it was made.</div>}
    </section>
  );
}

export function AgentKeys() {
  const keys = useJade((st) => st.agentKeys);
  const role = useJade((st) => st.role);
  const projects = useJade((st) => st.projects);
  const meId = useJade((st) => st.me?.id ?? null);
  const now = useNow();
  const workingNow = useWorking();
  const [creating, setCreating] = useState(false);
  // The first-run picker's client: the new key's name starts with it, and its reveal shows that client's setup.
  const [client, setClient] = useState<ClientId>("claude");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [created, setCreated] = useState<{ secret: string; agent: AgentKeyView } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const choices = useMemo(() => sidebarProjects(projects), [projects]);

  const refresh = useCallback(async () => {
    try {
      const r = await listAgents();
      store.getState().setAgentKeys(r.agents);
      setLoadError(null);
      // The drawer's assignee picker follows new and revoked keys.
      void listAssignable()
        .then((a) => store.getState().setAssignable(a.agents))
        .catch(() => {});
    } catch (e) {
      setLoadError(e instanceof ApiError && e.status === 403 ? "forbidden" : "Couldn't load your keys. Try again in a moment.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const working = useMemo(() => new Set(workingNow.map((w) => w.keyId)), [workingNow]);
  const live = (keys ?? []).filter((k) => !k.revokedAt);
  const gone = (keys ?? []).filter((k) => k.revokedAt);
  const viewer = role === "viewer" || loadError === "forbidden";
  const editing = editingId ? (keys ?? []).find((k) => k.keyId === editingId && !k.revokedAt) : undefined;

  return (
    <>
      <div className={k.top}>
        {!viewer && keys && keys.length > 0 ? (
          <p className={k.finding}>
            {working.size > 0 ? `${working.size} working now · ` : ""}
            {live.length} active {live.length === 1 ? "key" : "keys"}
            {gone.length ? ` · ${gone.length} revoked` : ""}
          </p>
        ) : (
          <span />
        )}
        {/* The first run has its own "Create a key for …" button. */}
        {!viewer && !creating && !created && !editingId && live.length > 0 && (
          <button type="button" className="btn primary" style={{ whiteSpace: "nowrap", flex: "none" }} onClick={() => setCreating(true)}>
            <PlusIcon />
            New key
          </button>
        )}
      </div>

      {viewer && <div className={v.empty}>Viewers can&apos;t manage agent keys. Ask the workspace owner for one.</div>}
      {!viewer && loadError && <div className={v.empty}>{loadError}</div>}

      {creating && (
        <KeyPanel
          projects={choices}
          visible={projects}
          meId={meId}
          initialName={live.length === 0 ? `${CLIENTS.find((c) => c.id === client)!.label} · ` : undefined}
          onCancel={() => setCreating(false)}
          onCreated={(secret, agent) => {
            setCreating(false);
            setCreated({ secret, agent });
            void refresh();
          }}
        />
      )}
      {editing && (
        <KeyPanel
          key={editing.keyId}
          projects={choices}
          visible={projects}
          meId={meId}
          editing={editing}
          onCancel={() => setEditingId(null)}
          onSaved={() => {
            setEditingId(null);
            void refresh();
          }}
        />
      )}
      {created && <Reveal secret={created.secret} agent={created.agent} client={client} onDone={() => setCreated(null)} />}
      {!viewer && !created && live.length > 0 && <FirstCall keys={live} onConnected={() => void refresh()} />}

      {!viewer && keys && live.length === 0 && !creating && !created && <ConnectFirst client={client} onClient={setClient} onCreate={() => setCreating(true)} />}
      {!viewer && (live.length > 0 || (showRevoked && gone.length > 0)) && (
        <table className={p.table}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Can see</th>
              <th>Access</th>
              <th>Last used</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...live, ...(showRevoked ? gone : [])].map((k) => (
              <KeyRow
                key={k.keyId}
                k={k}
                meId={meId}
                projects={projects}
                now={now}
                working={working.has(k.keyId)}
                editing={editingId === k.keyId}
                onEdit={() => {
                  // A key still on show stays (it is shown only once); the form's name field takes focus and scrolls into view.
                  setCreating(false);
                  setEditingId(k.keyId);
                }}
                onRevoked={() => {
                  if (editingId === k.keyId) setEditingId(null);
                  void refresh();
                }}
              />
            ))}
          </tbody>
        </table>
      )}
      {!viewer && gone.length > 0 && (
        <button type="button" className={p.textbtn} style={{ marginTop: 12 }} onClick={() => setShowRevoked((x) => !x)} aria-expanded={showRevoked}>
          {showRevoked ? "Hide revoked keys" : `Show ${gone.length} revoked ${gone.length === 1 ? "key" : "keys"}`}
        </button>
      )}
      {!viewer && <RepoSnippet />}
    </>
  );
}

/** Claude Code · Codex · Cursor · Other MCP: which setup to show. */
function ClientPicker({ value, onChange }: { value: ClientId; onChange: (c: ClientId) => void }) {
  return (
    <div className={k.seg} role="radiogroup" aria-label="Your agent">
      {CLIENTS.map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={value === c.id} onClick={() => onChange(c.id)}>
          {c.label}
        </button>
      ))}
    </div>
  );
}

/**
 * First run (mockups/settings.html "Connect your first agent"): the lease drawing, a client picker, that client's real
 * setup from docs/agents.md (the key goes in once it is made), and the three steps. No command that doesn't exist.
 */
function ConnectFirst({ client, onClient, onCreate }: { client: ClientId; onClient: (c: ClientId) => void; onCreate: () => void }) {
  const origin = typeof window === "undefined" ? "" : apiOrigin(window.location);
  const setup = clientSnippet(client, origin, "jade_live_…");
  const label = CLIENTS.find((c) => c.id === client)!.label;
  return (
    <section className={k.connect} aria-label="Connect your first agent" data-testid="connect-first">
      <div className={k.connectBox}>
        <Art name="lease" width={240} className={k.art} />
        <div className={k.connectMain}>
          <h2 className={k.connectTitle}>Connect your first agent</h2>
          <p className={k.connectLead}>Make a key for the agent, then add Jade to it with the key. The agent can then claim a task, and you watch it here.</p>
          <ClientPicker value={client} onChange={onClient} />
          <div className={k.cmd}>
            <span className={k.where}>{setup.where}</span>
            <pre data-testid="setup-command">{setup.text}</pre>
          </div>
          <div className={k.connectFoot}>
            <button type="button" className="btn primary" onClick={onCreate}>
              Create a key for {label}
            </button>
            <a className="btn ghost" href="/docs/agents" target="_blank" rel="noreferrer">
              Setup guide
            </a>
          </div>
        </div>
      </div>
      <ol className={k.next}>
        <li>
          <span className="eyebrow">01 · Connect</span>
          <p>The key is scoped to the projects you pick. Jade shows it once; the agent keeps it.</p>
        </li>
        <li>
          <span className="eyebrow">02 · Claim</span>
          <p>The agent claims a task and holds a lease that renews on each call.</p>
        </li>
        <li>
          <span className="eyebrow">03 · Watch</span>
          <p>Its steps, checkpoints and questions show up in Now and the Inbox.</p>
        </li>
      </ol>
    </section>
  );
}

/**
 * "Waiting for the first call…" while no key has been used yet. It looks again every few seconds (a key's first read
 * shows only on the key), and the agent's first claim or write arrives on the live feed; then it says so, once.
 */
function FirstCall({ keys, onConnected }: { keys: AgentKeyView[]; onConnected: () => void }) {
  const runs = useJade((st) => st.runs);
  const events = useJade((st) => st.agentEvents);
  const used = keys.find((x) => x.lastUsedAt);
  const ran = runs ? [...runs.live, ...runs.recent].find((r) => keys.some((x) => x.keyId === r.agent.keyId)) : undefined;
  const wrote = keys.find((x) => (events[x.keyId]?.length ?? 0) > 0);
  const connected = used ?? (ran ? keys.find((x) => x.keyId === ran.agent.keyId) : undefined) ?? wrote;
  const [justNow, setJustNow] = useState<string | null>(null);
  const waiting = !connected;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(onConnected, 4000);
    return () => {
      clearInterval(t);
    };
  }, [waiting, onConnected]);
  const was = useRef(waiting);
  useEffect(() => {
    if (was.current && !waiting && connected) setJustNow(connected.name);
    was.current = waiting;
  }, [waiting, connected]);
  if (waiting)
    return (
      <p className={k.wait} role="status" data-testid="first-call">
        <span className={k.spin}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="1.5 2.25" strokeLinecap="round" />
          </svg>
        </span>
        Waiting for the first call…
        <span className={k.waitHint}>Add Jade to your agent with the key, then ask it to take a task.</span>
      </p>
    );
  if (!justNow) return null;
  return (
    <p className={`${k.wait} ${k.ok}`} role="status" data-testid="first-call">
      <StateGlyph state="working" bare />
      {justNow} is connected. It can claim tasks now.
    </p>
  );
}
