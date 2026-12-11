"use client";

import { ESC_RANK, useEscapeLayer, useEscGuard } from "@/lib/escape";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ago } from "@/lib/agents";
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  rotateWebhookSecret,
  testWebhook,
  updateWebhook,
  webhookDeliveries,
  type Role,
  type WebhookDelivery,
  type WebhookView,
} from "@/lib/api";
import { useNow } from "@/lib/useNow";
import { PHONE_QUERY, useMediaQuery, useMotionVariants } from "@/lib/useMotion";
import {
  emptyHookForm,
  endpointLabel,
  EVENT_OPTIONS,
  eventLabel,
  eventsLabel,
  hookBody,
  hookFormFrom,
  hookFormView,
  hookPatch,
  QUERY_TOKEN_HINT,
  RESTORE_HINT,
  lastDeliveryText,
  resultText,
  STATUS_WORD,
  URL_MAX,
  webhookError,
  type HookForm,
} from "@/lib/webhooks";
import { CloseIcon, CopyIcon, PlusIcon, TickIcon } from "./Icons";
import d from "./drawer.module.css";
import p from "./pages.module.css";
import w from "./webhooks.module.css";

/**
 * Settings → Webhooks (Ruling 43), owner only: the list (endpoint, events, last delivery, on/off), a create
 * panel (URL, events, an optional custom header) and the same panel to edit a saved hook, the signing secret shown ONCE, Send test, the delivery log
 * in a sheet (with Rotate secret), and delete with a confirm. Members never see this section.
 */

function CopySecret({ secret }: { secret: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={p.copy}
      aria-label={done ? "Secret copied" : "Copy secret"}
      onClick={() =>
        void navigator.clipboard.writeText(secret).then(
          () => {
            setDone(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setDone(false), 1600);
          },
          () => setDone(false),
        )
      }
    >
      {done ? <TickIcon size={12} /> : <CopyIcon size={13} />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** The signing secret, shown once. It lives only in this component's state and is dropped on Done. */
export function SecretReveal({ secret, host, rotated, onDone }: { secret: string; host: string; rotated: boolean; onDone: () => void }) {
  // Shown once: Esc never dismisses it.
  useEscGuard(true);
  return (
    <section className={p.reveal} aria-label="Signing secret">
      <div className={p.revealHead}>
        <TickIcon />
        <div>
          <b>{rotated ? `New signing secret for ${host}.` : `Webhook added for ${host}.`}</b>
          <p>
            Copy the signing secret now and keep it with your receiver. Jade stores it encrypted and won&apos;t show it again.
            {rotated ? " The old secret has stopped working." : ""}
          </p>
        </div>
      </div>
      <div className={p.secret}>
        <code data-testid="webhook-secret">{secret}</code>
        <CopySecret secret={secret} />
      </div>
      <p className={p.help} style={{ marginTop: 10 }}>
        Each request carries <span className="mono">Jade-Signature: t=…,v1=…</span>, an HMAC-SHA256 of <span className="mono">t.body</span> with this secret.
      </p>
      <div className={p.foot}>
        <button type="button" className="btn primary" onClick={onDone}>
          Done
        </button>
      </div>
    </section>
  );
}

export function CreatePanel({ onCancel, onCreated }: { onCancel: () => void; onCreated: (hook: WebhookView, secret: string) => void }) {
  return <HookPanel onCancel={onCancel} onCreated={onCreated} />;
}

/** Change a saved hook's URL, events or header without making a new one: the secret stays (PATCH). */
export function EditPanel({ hook, onCancel, onSaved }: { hook: WebhookView; onCancel: () => void; onSaved: (hook: WebhookView) => void }) {
  return <HookPanel editing={hook} onCancel={onCancel} onSaved={onSaved} />;
}

/** The webhook form: a new hook, or with `editing` a saved one (only what changed is sent). */
function HookPanel({
  editing,
  onCancel,
  onCreated,
  onSaved,
}: {
  editing?: WebhookView;
  onCancel: () => void;
  onCreated?: (hook: WebhookView, secret: string) => void;
  onSaved?: (hook: WebhookView) => void;
}) {
  const [form, setForm] = useState<HookForm>(() => (editing ? hookFormFrom(editing) : emptyHookForm()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => urlRef.current?.focus(), []);
  useEscGuard(true, onCancel);
  const view = hookFormView(form);
  const patch = editing ? hookPatch(form, editing) : null;
  const canSubmit = view.canCreate && (!patch || Object.keys(patch).length > 0);
  const id = editing ? `hook-${editing.id}` : "hook";
  const title = editing ? `Edit the webhook for ${endpointLabel(editing.url).host}` : "New webhook";

  const submit = async () => {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (editing && patch) {
        onSaved?.((await updateWebhook(editing.id, patch)).webhook);
      } else {
        const r = await createWebhook(hookBody(form));
        onCreated?.(r.webhook, r.secret);
      }
    } catch (e) {
      setError(webhookError(e, editing ? "Couldn't save the webhook. Try again." : "Couldn't add the webhook. Try again."));
      setBusy(false);
    }
  };

  return (
    <form
      className={p.panel}
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2>{title}</h2>
      <div className={p.row}>
        <div>
          <label className={p.label} htmlFor={`${id}-url`}>
            URL
          </label>
          <div className={p.desc}>Jade sends a signed POST here. It must be https and on the public internet. Put a token in the custom header, not in the URL.</div>
        </div>
        <div className={p.ctrl}>
          <input
            id={`${id}-url`}
            ref={urlRef}
            className={`${p.input} ${p.mono}`}
            value={form.url}
            maxLength={URL_MAX}
            placeholder="https://example.com/hooks/jade"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={form.url.trim().length > 0 && !view.urlOk}
            onChange={(e) => {
              setError(null); // the server's reason was about the URL as it was
              setForm((f) => ({ ...f, url: e.target.value }));
            }}
          />
          {view.queryHint && (
            <div className={p.help} data-testid="query-hint">
              {QUERY_TOKEN_HINT}
            </div>
          )}
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label} id={`${id}-events`}>
            Events
          </div>
          <div className={p.desc}>What to send. Every change to a task in any project, private ones included.</div>
        </div>
        <div className={p.ctrl}>
          <div className={p.checks} role="group" aria-labelledby={`${id}-events`} style={{ maxHeight: "none" }}>
            {EVENT_OPTIONS.map((ev) => (
              <label key={ev.id} className={p.check} title={ev.desc}>
                <input
                  type="checkbox"
                  checked={form.events.includes(ev.id)}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, events: e.target.checked ? [...f.events, ev.id] : f.events.filter((x) => x !== ev.id) }))
                  }
                />
                {ev.label}
                <span className="mono">{ev.id}</span>
              </label>
            ))}
          </div>
          {view.restoreHint && (
            <div className={p.help} data-testid="restore-hint">
              {RESTORE_HINT}
            </div>
          )}
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label}>Custom header</div>
          <div className={p.desc}>Optional. For a receiver that wants a token, such as Authorization. Stored encrypted.</div>
        </div>
        <div className={p.ctrl}>
          {form.keepHeader && editing?.headerName ? (
            <>
              <div className={p.help} data-testid="kept-header">
                Sends <span className="mono">{editing.headerName}</span>. Its value is stored encrypted and isn&apos;t shown.
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="btn" onClick={() => setForm((f) => ({ ...f, keepHeader: false, withHeader: true, headerName: editing.headerName ?? "", headerValue: "" }))}>
                  Replace
                </button>
                <button type="button" className={p.textbtn} onClick={() => setForm((f) => ({ ...f, keepHeader: false, withHeader: false, headerName: "", headerValue: "" }))}>
                  Remove
                </button>
              </div>
            </>
          ) : form.withHeader ? (
            <>
              <div className={w.headerRow}>
                <input
                  className={`${p.input} ${p.mono}`}
                  aria-label="Header name"
                  placeholder="Authorization"
                  value={form.headerName}
                  maxLength={64}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setForm((f) => ({ ...f, headerName: e.target.value }))}
                />
                <input
                  type="password"
                  className={`${p.input} ${p.mono}`}
                  aria-label="Header value"
                  placeholder="Bearer …"
                  value={form.headerValue}
                  maxLength={1000}
                  spellCheck={false}
                  autoComplete="new-password"
                  onChange={(e) => setForm((f) => ({ ...f, headerValue: e.target.value }))}
                />
              </div>
              {view.headerIssue && (form.headerName || form.headerValue) && <div className={p.help}>{view.headerIssue}</div>}
              <button type="button" className={p.textbtn} style={{ alignSelf: "flex-start" }} onClick={() => setForm((f) => ({ ...f, withHeader: false, headerName: "", headerValue: "" }))}>
                No header
              </button>
            </>
          ) : editing?.headerName ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className={p.help}>The header will be removed.</span>
              <button type="button" className={p.textbtn} onClick={() => setForm((f) => ({ ...f, keepHeader: true }))}>
                Keep it
              </button>
              <button type="button" className="btn" onClick={() => setForm((f) => ({ ...f, withHeader: true }))}>
                Add a header
              </button>
            </div>
          ) : (
            <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setForm((f) => ({ ...f, withHeader: true }))}>
              Add a header
            </button>
          )}
        </div>
      </div>
      <div className={p.foot}>
        {error && (
          <span className={p.err} role="alert">
            {error}
          </span>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!canSubmit || busy}>
          {editing ? (busy ? "Saving…" : "Save changes") : busy ? "Adding…" : "Add webhook"}
        </button>
      </div>
    </form>
  );
}

export function HookRow({
  hook,
  now,
  onChanged,
  onRemoved,
  onOpenLog,
  onEdit,
}: {
  hook: WebhookView;
  now: number;
  onChanged: (h: WebhookView) => void;
  onRemoved: () => void;
  onOpenLog: () => void;
  onEdit?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  useEscGuard(asking, () => setAsking(false));
  const [busy, setBusy] = useState<null | "toggle" | "test" | "delete">(null);
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ep = endpointLabel(hook.url);
  const last = lastDeliveryText(hook);
  const lastAt = hook.lastDelivery ? ago(hook.lastDelivery.at, now) : null;

  const toggle = async () => {
    setBusy("toggle");
    setError(null);
    try {
      onChanged((await updateWebhook(hook.id, { active: !hook.active })).webhook);
    } catch (e) {
      setError(webhookError(e));
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy("test");
    setError(null);
    setTested(null);
    try {
      const { delivery } = await testWebhook(hook.id);
      const ok = delivery.status === "delivered";
      setTested({ ok, text: `${ok ? "Test delivered" : "Test failed"} · ${resultText(delivery)}${delivery.latencyMs !== null ? ` · ${delivery.latencyMs} ms` : ""}` });
      onChanged({ ...hook, lastDelivery: { status: delivery.status, statusCode: delivery.statusCode, errorClass: delivery.errorClass, at: delivery.lastAttemptAt ?? delivery.createdAt, event: delivery.event } });
    } catch (e) {
      setError(webhookError(e, "Couldn't send the test. Try again."));
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy("delete");
    setError(null);
    try {
      await deleteWebhook(hook.id);
      onRemoved();
    } catch (e) {
      setError(webhookError(e, "Couldn't delete. Try again."));
      setBusy(null);
    }
  };

  return (
    <tr className={hook.active ? "" : p.muted} data-hook={hook.id}>
      <td>
        <div className={w.endpoint}>
          <span className={w.host}>{ep.host}</span>
          {ep.path && <span className={w.path}>{ep.path}</span>}
          {hook.headerName && <span className={w.headerTag}>Sends {hook.headerName}</span>}
        </div>
        <div className={p.phoneMeta}>
          {eventsLabel(hook.events)} · {last.text}
        </div>
      </td>
      <td>
        <div className={w.events}>{eventsLabel(hook.events)}</div>
      </td>
      <td>
        <div className={w.result} data-testid="last-delivery">
          <span className={w.tone} data-tone={last.tone} aria-hidden />
          {last.text}
        </div>
        {lastAt && <div className={w.when}>{lastAt}</div>}
      </td>
      <td>
        {asking ? (
          <div className={p.ask} role="group" aria-label={`Delete the webhook for ${ep.host}`}>
            <span>Delete? Nothing more is sent, and its log goes too.</span>
            <button type="button" className={`btn ${p.dangerBtn}`} onClick={() => void remove()} disabled={busy !== null}>
              {busy === "delete" ? "Deleting…" : "Delete"}
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)} disabled={busy !== null}>
              Cancel
            </button>
          </div>
        ) : (
          <div className={w.actions}>
            <button
              type="button"
              role="switch"
              className={w.switch}
              aria-checked={hook.active}
              aria-label={`${hook.active ? "Turn off" : "Turn on"} the webhook for ${ep.host}`}
              title={hook.active ? "On" : "Off"}
              disabled={busy !== null}
              onClick={() => void toggle()}
            />
            <button
              type="button"
              className={p.textbtn}
              onClick={() => void test()}
              disabled={busy !== null || !hook.active}
              title={hook.active ? undefined : "Turn the webhook on to send a test"}
            >
              {busy === "test" ? "Sending…" : "Send test"}
            </button>
            {onEdit && (
              <button type="button" className={p.textbtn} onClick={onEdit} aria-label={`Edit the webhook for ${ep.host}`}>
                Edit
              </button>
            )}
            <button type="button" className={p.textbtn} onClick={onOpenLog} aria-label={`Deliveries for ${ep.host}`}>
              Deliveries
            </button>
            <button type="button" className={p.revoke} onClick={() => setAsking(true)} aria-label={`Delete the webhook for ${ep.host}`}>
              Delete
            </button>
          </div>
        )}
        {tested && (
          <div className={`${w.tested} ${tested.ok ? p.ok : p.err}`} role="status">
            {tested.text}
          </div>
        )}
        {error && (
          <div className={p.err} role="alert">
            {error}
          </div>
        )}
      </td>
    </tr>
  );
}

/** The delivery log of one hook, in a sheet: newest first, refreshed every few seconds while open. */
export function DeliveryLog({ hook, onClose, onRotated }: { hook: WebhookView; onClose: () => void; onRotated: (h: WebhookView, secret: string) => void }) {
  const [rows, setRows] = useState<WebhookDelivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const now = useNow();
  const phone = useMediaQuery(PHONE_QUERY);
  const v = useMotionVariants();
  const variants = phone ? v.drawerUp : v.drawerSide;
  const ep = endpointLabel(hook.url);

  const load = useCallback(async () => {
    try {
      setRows((await webhookDeliveries(hook.id)).deliveries);
      setError(null);
    } catch (e) {
      setError(webhookError(e, "Couldn't load the deliveries."));
    }
  }, [hook.id]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // Focus once on open; Esc closes it when it is the topmost layer (lib/escape.ts).
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  useEscapeLayer(true, ESC_RANK.dialog, () => closeRef.current());

  const rotate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await rotateWebhookSecret(hook.id);
      setAsking(false);
      onRotated(r.webhook, r.secret);
    } catch (e) {
      setError(webhookError(e, "Couldn't rotate the secret. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.aside
      ref={ref}
      className={d.drawer}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-label={`Deliveries for ${ep.host}`}
      data-testid="delivery-log"
      initial={variants.initial}
      animate={variants.animate}
      exit={variants.exit}
    >
      <div className={d.head}>
        <span className={w.title}>Deliveries · {ep.host}</span>
        <span className={d.sp} />
        <button type="button" className={d.hbtn} onClick={onClose} aria-label="Close deliveries">
          <CloseIcon />
        </button>
      </div>
      <div className={w.logBody}>
        <p className={w.logIntro}>
          The last 50 deliveries. A failed one is retried with growing gaps for up to 24 hours. Response bodies are never stored.
        </p>
        {error && (
          <p className={p.err} role="alert">
            {error}
          </p>
        )}
        {rows === null ? (
          <p className={w.logEmpty}>Loading…</p>
        ) : rows.length === 0 ? (
          <p className={w.logEmpty}>Nothing sent yet. Change a task, or use Send test.</p>
        ) : (
          <ul className={w.log}>
            {rows.map((r) => (
              <li key={r.id} data-testid="delivery" data-status={r.status}>
                <span className={w.ev}>{eventLabel(r.event)}</span>
                <span className={w.result}>
                  <span className={w.tone} data-tone={r.status === "delivered" ? "ok" : r.status === "pending" ? "wait" : "bad"} aria-hidden />
                  {STATUS_WORD[r.status]} · {resultText(r)}
                </span>
                <span className={w.meta}>
                  {ago(r.lastAttemptAt ?? r.createdAt, now)}
                  {r.latencyMs !== null ? ` · ${r.latencyMs} ms` : ""} · {r.attempts} {r.attempts === 1 ? "attempt" : "attempts"}
                  {r.nextAttemptAt ? ` · next try ${new Date(r.nextAttemptAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""} ·{" "}
                  <span className="mono">{r.id.slice(0, 8)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className={w.logFoot}>
          {asking ? (
            <span className={p.ask} role="group" aria-label="Rotate the signing secret">
              <span>Rotate? The current secret stops working at once.</span>
              <button type="button" className={`btn ${p.dangerBtn}`} onClick={() => void rotate()} disabled={busy}>
                {busy ? "Rotating…" : "Rotate"}
              </button>
              <button type="button" className="btn" onClick={() => setAsking(false)} disabled={busy}>
                Cancel
              </button>
            </span>
          ) : (
            <button type="button" className="btn" onClick={() => setAsking(true)}>
              Rotate signing secret
            </button>
          )}
        </div>
      </div>
    </motion.aside>
  );
}

export function WebhooksSection() {
  const now = useNow();
  const [hooks, setHooks] = useState<WebhookView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reveal, setReveal] = useState<{ secret: string; host: string; rotated: boolean } | null>(null);
  const [logFor, setLogFor] = useState<string | null>(null);
  const [editFor, setEditFor] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setHooks((await listWebhooks()).webhooks);
      setLoadError(null);
    } catch (e) {
      setLoadError(webhookError(e, "Couldn't load the webhooks. Try again in a moment."));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const replace = (h: WebhookView) => setHooks((cur) => (cur ?? []).map((x) => (x.id === h.id ? h : x)));
  const logHook = hooks?.find((h) => h.id === logFor) ?? null;
  const editHook = hooks?.find((h) => h.id === editFor) ?? null;

  return (
    <section className={p.section} aria-labelledby="hooks-h">
      <h2 className={p.group} id="hooks-h" style={{ display: "flex", alignItems: "center" }}>
        Webhooks
      </h2>
      <div className={p.row} style={{ borderBottom: 0, paddingBottom: 0 }}>
        <div>
          <div className={p.label}>Send task changes to your own services</div>
          <div className={p.desc}>A signed POST for each event you pick, retried for up to a day if your endpoint is down. Only you can see this.</div>
        </div>
        <div className={p.ctrl} style={{ alignItems: "flex-end" }}>
          {!creating && !reveal && !editFor && (
            <button type="button" className="btn" onClick={() => setCreating(true)}>
              <PlusIcon />
              New webhook
            </button>
          )}
        </div>
      </div>

      {creating && (
        <CreatePanel
          onCancel={() => setCreating(false)}
          onCreated={(hook, secret) => {
            setCreating(false);
            setHooks((cur) => [...(cur ?? []), hook]);
            setReveal({ secret, host: endpointLabel(hook.url).host, rotated: false });
          }}
        />
      )}
      {editHook && (
        <EditPanel
          key={editHook.id}
          hook={editHook}
          onCancel={() => setEditFor(null)}
          onSaved={(h) => {
            replace(h);
            setEditFor(null);
          }}
        />
      )}
      {reveal && <SecretReveal secret={reveal.secret} host={reveal.host} rotated={reveal.rotated} onDone={() => setReveal(null)} />}
      {loadError && <p className={p.err}>{loadError}</p>}
      {hooks && hooks.length === 0 && !creating && !reveal && <p className={p.help} style={{ marginTop: 12 }}>No webhooks yet.</p>}
      {hooks && hooks.length > 0 && (
        <table className={`${p.table} ${w.hooks}`} aria-label="Webhooks">
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Events</th>
              <th>Last delivery</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {hooks.map((h) => (
              <HookRow
                key={h.id}
                hook={h}
                now={now}
                onChanged={replace}
                onRemoved={() => {
                  setHooks((cur) => (cur ?? []).filter((x) => x.id !== h.id));
                  if (logFor === h.id) setLogFor(null);
                  if (editFor === h.id) setEditFor(null);
                }}
                onOpenLog={() => setLogFor(h.id)}
                onEdit={() => {
                  setCreating(false);
                  setReveal(null);
                  setEditFor(h.id);
                }}
              />
            ))}
          </tbody>
        </table>
      )}
      <AnimatePresence>
        {logHook && (
          <DeliveryLog
            key={logHook.id}
            hook={logHook}
            onClose={() => setLogFor(null)}
            onRotated={(h, secret) => {
              replace(h);
              setLogFor(null);
              setReveal({ secret, host: endpointLabel(h.url).host, rotated: true });
            }}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

/** Owner only (Ruling 43): members, viewers and anyone still loading see nothing at all. */
export function OwnerWebhooks({ role }: { role: Role | null }) {
  return role === "owner" ? <WebhooksSection /> : null;
}
