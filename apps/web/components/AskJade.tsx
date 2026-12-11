"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { API_BASE, chatHistory, clearChatHistory, getAiSettings } from "@/lib/api";
import { chatItems, chatProblem, confirmState, forgetChatState, messageText, modelLabel, toUiMessages, type ChatItem } from "@/lib/chat";
import { createConfirmFlow, defaultConfirmDeps } from "@/lib/confirmFlow";
import { localIsoDate, todayTasks } from "@/lib/derive";
import { receipts } from "@/lib/receipts";
import { useJade } from "@/lib/store";
import { askSheet, useAskSheet } from "@/lib/askSheet";
import { ui, useUi } from "@/lib/ui";
import { useToday } from "@/lib/useToday";
import { useWorking } from "@/lib/useWorking";
import { AlertIcon } from "./Icons";
import { ConfirmCard, Receipt } from "./Receipt";
import { Icon } from "./ui/Icon";
import a from "./ask.module.css";

/**
 * Ask Jade (Ruling 35): the AI panel. Replies stream in with the AI SDK's useChat; the server keeps
 * the history, so the transport sends only the new message's text. Every change the model makes shows
 * as a receipt with Undo; a gated change (a delete, a big undo, a bulk edit) shows Confirm / Cancel, and
 * only that Confirm unlocks it. It lives in the ⌘J sheet (AskSheet.tsx), mounted once, so the conversation survives
 * moving between screens.
 */

const transport = new DefaultChatTransport<UIMessage>({
  api: `${API_BASE}/chat`,
  credentials: "same-origin",
  // The server's contract (Task 10): { message } with text parts only; it loads the history itself.
  prepareSendMessagesRequest: ({ messages }) => {
    const last = messages[messages.length - 1];
    const parts = (last?.parts ?? []).flatMap((p) => (p.type === "text" ? [{ type: "text" as const, text: p.text }] : []));
    return { body: { message: { id: last?.id, role: "user", parts } } };
  },
});

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
const SUGGESTIONS = ["Plan my week", "What's late?", "Agent updates"];
const PROVIDER: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", openrouter: "OpenRouter", custom: "custom" };
const REF_RE = /\b([A-Z][A-Z0-9]{1,4}-\d{1,6})\b/g;

/** Inline text: refs in mono, **bold** as bold. Everything else as plain text (React escapes it). */
function inline(text: string, key: string) {
  const out: React.ReactNode[] = [];
  text.split(/(\*\*[^*]+\*\*)/g).forEach((chunk, i) => {
    if (/^\*\*[^*]+\*\*$/.test(chunk)) {
      out.push(<b key={`${key}b${i}`}>{chunk.slice(2, -2)}</b>);
      return;
    }
    chunk.split(REF_RE).forEach((bit, j) => {
      if (!bit) return;
      out.push(
        j % 2 === 1 ? (
          <span key={`${key}r${i}.${j}`} className="mono">
            {bit}
          </span>
        ) : (
          <Fragment key={`${key}t${i}.${j}`}>{bit}</Fragment>
        ),
      );
    });
  });
  return out;
}

/** A reply's text: paragraphs, and "- " lines as a list. */
function RichText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*[-*•] /.test(l)))
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*[-*•] /, ""), `${i}.${j}`)}</li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l, `${i}.${j}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

function Typing() {
  return (
    <div className={a.typing} aria-hidden>
      <i />
      <i />
      <i />
    </div>
  );
}

/** Today at a glance, from the workspace itself (no model call): due today, late, agents working. */
function Glance({ now }: { now: Date }) {
  const tasks = useJade((st) => st.tasks);
  const today = localIsoDate(now);
  const due = useMemo(() => todayTasks(tasks, today).filter((t) => t.due === today), [tasks, today]);
  const late = useMemo(() => todayTasks(tasks, today).filter((t) => t.due !== null && t.due < today), [tasks, today]);
  const working = useWorking();
  // Agent runs that need a person (Task 25): a question waiting, or a loop flagged.
  const runs = useJade((st) => st.runs);
  const need = useMemo(() => (runs?.live ?? []).filter((x) => x.state === "waiting_on_you" || x.loopFlag), [runs]);
  const list = (ts: typeof due) =>
    ts.length === 0 ? (
      "Nothing"
    ) : (
      <>
        {ts.slice(0, 2).map((t, i) => (
          <Fragment key={t.id}>
            {i > 0 && ", "}
            <span className="mono">{t.ref}</span> {t.title}
          </Fragment>
        ))}
        {ts.length > 2 && `, and ${ts.length - 2} more`}
      </>
    );
  return (
    <div className={a.brief}>
      <span className={`eyebrow ${a.stamp}`}>Today at a glance · {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      <p>Ask about your projects, or tell Jade what to change. Every change shows up here with Undo.</p>
      <dl className={a.glance}>
        <dt>Due today</dt>
        <dd>{list(due)}</dd>
        <dt>Late</dt>
        <dd>{list(late)}</dd>
        {need.length > 0 && (
          <>
            <dt>Needs you</dt>
            <dd data-testid="glance-needs-you">
              {need.slice(0, 2).map((x, i) => (
                <Fragment key={x.id}>
                  {i > 0 && "; "}
                  {x.agent.name} {x.state === "waiting_on_you" ? "asked on" : "is looping on"} <span className="mono">{x.task.ref}</span>
                </Fragment>
              ))}
              {need.length > 2 && `, and ${need.length - 2} more`}
              {" · "}
              <Link className={a.link} href="/now">
                Now
              </Link>
            </dd>
          </>
        )}
        <dt>Agents</dt>
        <dd>
          {working.length === 0
            ? "None working right now"
            : working.slice(0, 2).map((w, i) => (
                <Fragment key={w.keyId}>
                  {i > 0 && "; "}
                  {w.name}: {w.latest.verb.toLowerCase()} {w.latest.ref && <span className="mono">{w.latest.ref}</span>}
                </Fragment>
              ))}
        </dd>
      </dl>
    </div>
  );
}

export function AskJade({ open, onClose }: { open: boolean; onClose: () => void }) {
  const role = useJade((st) => st.role);
  const ai = useUi((u) => u.ai);
  const draft = useAskSheet((x) => x.draft);
  const focus = useAskSheet((x) => x.focus);
  const outbox = useAskSheet((x) => x.outbox);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const now = useToday();

  const { messages, setMessages, sendMessage, status, error, clearError, stop } = useChat({ id: "ask-jade", transport, throttle: 40 });
  const busy = status === "submitted" || status === "streaming";
  const hasKey = !!ai?.hasKey;
  const problem = chatProblem(error);
  const noKey = (ai !== null && !hasKey) || problem?.kind === "no_key";

  // The AI settings (shared with the Settings page) and the stored conversation, once.
  useEffect(() => {
    getAiSettings()
      .then((r) => ui.getState().setAi(r))
      .catch(() => {});
    chatHistory()
      .then((r) => setMessages(toUiMessages(r.messages)))
      .catch(() => setLoadFailed(true))
      .finally(() => setLoaded(true));
  }, [setMessages]);

  const send = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      clearError();
      void sendMessage({ text: t });
    },
    [sendMessage, clearError],
  );
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const flow = useMemo(() => createConfirmFlow(defaultConfirmDeps((t) => sendRef.current(t))), []);
  const [flowVersion, setFlowVersion] = useState(0);
  useEffect(() => flow.subscribe(() => setFlowVersion((v) => v + 1)), [flow]);

  // A send the server refused before answering (no key, rate limit, offline) was not saved: take it back
  // into the composer. Once per error.
  const handled = useRef<Error | undefined>(undefined);
  useEffect(() => {
    if (!error || handled.current === error) return;
    handled.current = error;
    const refused = typeof (error as { statusCode?: unknown }).statusCode === "number" || error instanceof TypeError;
    const last = messages[messages.length - 1];
    if (!refused || last?.role !== "user") return;
    setMessages(messages.slice(0, -1));
    if (!askSheet.getState().draft) askSheet.getState().setDraft(messageText(last));
    if ((error as { statusCode?: unknown }).statusCode === 409) getAiSettings().then((r) => ui.getState().setAi(r)).catch(() => {});
  }, [error, messages, setMessages]);

  // ⌘K "Ask …": send it once the panel is ready, or leave it in the composer when it can't be sent.
  useEffect(() => {
    if (!outbox || !loaded || ai === null) return;
    askSheet.getState().takeOutbox(outbox.id);
    if (hasKey && !busy) {
      send(outbox.text);
      return;
    }
    askSheet.getState().show(outbox.text);
  }, [outbox, loaded, ai, hasKey, busy, send]);

  // Opening the sheet (⌘J, ⌘K's Ask mode) focuses the composer, the cursor at the end of any draft.
  useEffect(() => {
    if (!focus || !open) return;
    const el = input.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [focus, open]);

  // Follow the conversation while the reader is at (or near) the bottom. Only the reader's own scrolling
  // (wheel, touch, keys, the scrollbar) can unpin it: a layout change that moves scrollTop must not.
  const pinned = useRef(true);
  const intent = useRef(0);
  const markIntent = () => {
    intent.current = Date.now();
  };
  // Clicking a button in the conversation is not scrolling; the scrollbar (the log itself) is.
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.target === e.currentTarget) markIntent();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (SCROLL_KEYS.has(e.key)) markIntent();
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (Date.now() - intent.current < 1000) pinned.current = gap < 80;
    // A resize or reflow moved it (the browser clamps scrollTop mid-layout): back to the bottom.
    else if (pinned.current && gap > 1) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, status, loaded, open]);
  // …and when the panel itself changes size (a phone rotating, the window resizing).
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinned.current) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const submit = () => {
    if (!draft.trim() || busy || !hasKey || !loaded) return;
    pinned.current = true;
    send(draft);
    askSheet.getState().setDraft("");
  };

  const clear = async () => {
    if (!clearing) {
      setClearing(true);
      setTimeout(() => setClearing(false), 3000);
      return;
    }
    setClearing(false);
    stop();
    await clearChatHistory().catch(() => {});
    setMessages([]);
    // This browser's remembered card and receipt states go with the conversation.
    forgetChatState(typeof window === "undefined" ? null : window.localStorage);
    receipts.reset();
    flow.reset();
    clearError();
  };

  const lastIndex = messages.length - 1;
  const last = messages[lastIndex];
  const lastItems: ChatItem[] = last?.role === "assistant" ? chatItems(last) : [];
  const waiting = busy && (last?.role !== "assistant" || lastItems.length === 0);
  void flowVersion;

  const provider = ai?.provider ? PROVIDER[ai.provider] ?? ai.provider : null;

  return (
    <>
      <div className={a.head}>
        <Icon name="ask" size={18} />
        <h2>Ask Jade</h2>
        <span className={a.model}>{ai === null ? "" : modelLabel(ai)}</span>
        {messages.length > 0 && (
          <button type="button" className={`${a.clear} ${clearing ? a.armed : ""}`} onClick={() => void clear()} aria-label={clearing ? "Confirm: clear the conversation" : "Clear the conversation"}>
            {clearing ? "Clear chat?" : "Clear"}
          </button>
        )}
        <button type="button" className={a.x} onClick={onClose} aria-label="Close Ask Jade" title="Close  Esc">
          <Icon name="x" />
        </button>
      </div>
      <div
        className={a.msgs}
        ref={scroller}
        onScroll={onScroll}
        onWheel={markIntent}
        onTouchMove={markIntent}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        role="log"
        aria-label="Conversation"
        aria-busy={busy}
      >
        {loaded && !noKey && <Glance now={now} />}
        {loaded && noKey && messages.length === 0 && (
          <p className={a.note} id="ask-note">
            Jade answers with your own Anthropic, OpenAI or Google key. Anything it changes shows up here as a receipt you can undo.{" "}
            {role === "owner" ? (
              <Link className={a.link} href="/settings/ai" onClick={onClose}>
                Add a key in Settings
              </Link>
            ) : (
              "The workspace owner can add one in Settings."
            )}
          </p>
        )}
        {loadFailed && <p className={a.note}>Couldn&apos;t load the earlier conversation.</p>}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={m.id} className={a.u}>
              {messageText(m)}
            </div>
          ) : m.role === "assistant" ? (
            <AssistantMessage key={m.id} m={m} index={i} messages={messages} flow={flow} busy={busy && i === lastIndex} chatBusy={busy} />
          ) : null,
        )}
        {waiting && (
          <div className={a.a}>
            <Typing />
          </div>
        )}
        {problem && (
          <div className={a.problem} role="alert">
            <AlertIcon />
            <span>
              {problem.text}{" "}
              {problem.kind === "no_key" && role === "owner" && (
                <Link className={a.link} href="/settings/ai" onClick={onClose}>
                  Open Settings
                </Link>
              )}
            </span>
          </div>
        )}
      </div>
      <div className={a.foot}>
        {hasKey && !busy && loaded && messages.length === 0 && (
          <div className={a.sugs}>
            {SUGGESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  pinned.current = true;
                  send(q);
                }}
              >
                {q}
              </button>
            ))}
          </div>
        )}
        <form
          className={a.compose}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={input}
            value={draft}
            rows={2}
            onChange={(e) => askSheet.getState().setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter is a new line (and never mid-composition, for IMEs).
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={noKey ? "Add an AI key in Settings to start" : "Ask, or tell Jade what to change…"}
            aria-label="Message Jade"
            aria-describedby={noKey ? "ask-note" : undefined}
            maxLength={8000}
          />
          {busy ? (
            <button type="button" className={a.send} aria-label="Stop" onClick={() => stop()}>
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button type="submit" className={a.send} aria-label="Send" disabled={!draft.trim() || !hasKey || !loaded}>
              <Icon name="send" size={14} />
            </button>
          )}
        </form>
        <div className={a.key}>
          <span>{hasKey && provider ? `Uses the workspace ${provider} key · Changes get a receipt` : "Bring your own AI key · Changes get a receipt"}</span>
          <span className="kbd">⌘J</span>
        </div>
      </div>
    </>
  );
}

function AssistantMessage({
  m,
  index,
  messages,
  flow,
  busy,
  chatBusy,
}: {
  m: UIMessage;
  index: number;
  messages: UIMessage[];
  flow: ReturnType<typeof createConfirmFlow>;
  /** This message is the reply still streaming. */
  busy: boolean;
  /** Any reply is streaming (Confirm waits for it to be saved). */
  chatBusy: boolean;
}) {
  // The reply's words first, then what it changed (receipts, confirmations), as in the prototype.
  const all = chatItems(m);
  const items = [...all.filter((x) => x.kind === "text"), ...all.filter((x) => x.kind !== "text")];
  if (!items.length && !busy) return null;
  // Only the newest "working" line shows, and only while this reply is still coming.
  const lastWorking = items.map((x) => x.kind).lastIndexOf("working");
  return (
    <div className={a.a}>
      {items.map((it, i) => {
        switch (it.kind) {
          case "text":
            return <RichText key={it.key} text={it.text} />;
          case "receipt":
            return <Receipt key={it.key} receipt={it.receipt} arrive={busy} />;
          case "confirm":
            return (
              <ConfirmCard
                key={it.key}
                summary={it.summary}
                state={confirmState(it.confirmationKey, index, messages, flow.get(it.callId))}
                error={flow.error(it.callId)}
                busy={chatBusy}
                arrive={busy}
                onConfirm={() => void flow.confirm(it.callId, it.confirmationKey)}
                onCancel={() => flow.cancel(it.callId)}
              />
            );
          case "note":
            return (
              <p key={it.key} className={a.note}>
                {it.text}
              </p>
            );
          case "working":
            return busy && i === lastWorking ? (
              <div key={it.key} className={a.working} role="status">
                <Typing />
                {it.label}…
              </div>
            ) : null;
        }
      })}
      {busy && items.length > 0 && items[items.length - 1]!.kind !== "working" && items[items.length - 1]!.kind !== "text" && (
        <div className={a.working} role="status">
          <Typing />
          Jade is working…
        </div>
      )}
    </div>
  );
}
