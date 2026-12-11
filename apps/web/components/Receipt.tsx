"use client";

import { useState, useSyncExternalStore } from "react";
import type { ConfirmState, ReceiptData } from "@/lib/chat";
import { initialReceipt, receipts as defaultReceipts, type Receipts } from "@/lib/receipts";
import { useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { AlertIcon, TickIcon } from "./Icons";
import s from "./ask.module.css";

const REFS_SHOWN = 6;

/** The mono line under a receipt: its refs (each opens the task), or what kind of thing changed. */
function Refs({ entities }: { entities: ReceiptData["entities"] }) {
  const tasks = useJade((st) => st.tasks);
  const projects = useJade((st) => st.projects);
  const refs = entities.filter((e) => e.type === "task" && e.ref);
  if (!refs.length) {
    const p = entities.find((e) => e.type === "project");
    const proj = p ? projects[p.id] : undefined;
    return <div className={s.refs}>{proj ? `${proj.key} · ${proj.name}` : "Project"}</div>;
  }
  const shown = refs.slice(0, REFS_SHOWN);
  const single = refs.length === 1 ? tasks[refs[0]!.id] : undefined;
  return (
    <div className={s.refs}>
      {shown.map((e, i) => (
        <span key={e.id}>
          {i > 0 && " · "}
          {tasks[e.id] ? (
            <button type="button" onClick={() => ui.getState().openDrawer(e.id)} aria-label={`Open ${e.ref}`}>
              {e.ref}
            </button>
          ) : (
            e.ref
          )}
        </span>
      ))}
      {refs.length > REFS_SHOWN && ` · +${refs.length - REFS_SHOWN} more`}
      {single && projects[single.projectId] && ` · ${projects[single.projectId]!.name}`}
    </div>
  );
}

/**
 * One change the AI made: a green tick, the summary, its refs, and Undo. After Undo it reads as undone
 * (struck through, faded) with Redo. A conflict offers Keep current / Restore right on the card.
 */
export function Receipt({ receipt, controller = defaultReceipts, arrive = false }: { receipt: ReceiptData; controller?: Receipts; arrive?: boolean }) {
  // One that arrives during a reply slides up and settles (Ruling 39); history loads in place.
  const [fresh] = useState(arrive);
  // Receipts only render after the chat history loads in the browser, so the server snapshot never hydrates.
  const snapshot = () => controller.peek(receipt.groupId);
  const stored = useSyncExternalStore(controller.subscribe, snapshot, snapshot);
  const st = stored ?? initialReceipt(receipt.groupId);
  const undone = st.phase === "undone";
  return (
    <div className={`${s.receipt} ${undone ? s.undone : ""} ${fresh ? s.arrive : ""}`} data-receipt={receipt.groupId}>
      <span className={s.ok}>
        <TickIcon />
      </span>
      <div className={s.what}>
        <b>{receipt.summary}</b>
        <Refs entities={receipt.entities} />
      </div>
      <button
        type="button"
        className={s.undo}
        disabled={st.busy || st.final || st.conflict}
        onClick={() => void controller.toggle(receipt.groupId)}
        aria-label={`${undone ? "Redo" : "Undo"}: ${receipt.summary}`}
      >
        {undone ? "Redo" : "Undo"}
      </button>
      {st.conflict && (
        <div className={s.line} role="group" aria-label="Changed since">
          <span>Someone changed this since.</span>
          <button type="button" className={s.mini} onClick={() => controller.keep(receipt.groupId)}>
            Keep current
          </button>
          <button type="button" className={s.mini} onClick={() => void controller.toggle(receipt.groupId, true)}>
            Restore
          </button>
        </div>
      )}
      {st.error && (
        <div className={`${s.line} ${st.final ? "" : s.err}`} role="status">
          {st.error}
        </div>
      )}
    </div>
  );
}

const SETTLED: Partial<Record<ConfirmState, string>> = {
  confirmed: "Confirmed.",
  done: "Confirmed and done.",
  cancelled: "Cancelled. Nothing was changed.",
  stale: "Not confirmed. Nothing was changed.",
};

/**
 * A gated change (a delete, a big undo, a bulk edit) waiting for the person: the summary of what would
 * happen, with Confirm and Cancel. Only this Confirm unlocks it; typing "yes" does not (Ruling 29).
 */
export function ConfirmCard({
  summary,
  state,
  error,
  busy = false,
  arrive = false,
  onConfirm,
  onCancel,
}: {
  summary: string;
  state: ConfirmState;
  error: string | null;
  /** The reply is still streaming: the server learns this card only once the reply is saved. */
  busy?: boolean;
  /** It arrived during a reply: it slides up and settles. */
  arrive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const open = state === "open" || state === "failed" || state === "confirming";
  const settled = SETTLED[state];
  const [fresh] = useState(arrive);
  return (
    <div className={`${s.confirm} ${open ? "" : s.settled} ${fresh ? s.arrive : ""}`} role="group" aria-label="Needs your OK">
      <span className={s.q}>{state === "done" ? <TickIcon /> : <AlertIcon />}</span>
      <div>
        <b>{summary}</b>
        {open && (
          <div className={s.acts}>
            <button type="button" className={`${s.mini} ${s.dark}`} onClick={onConfirm} disabled={state === "confirming" || busy}>
              {state === "confirming" ? "Confirming…" : busy ? "Finishing…" : "Confirm"}
            </button>
            <button type="button" className={s.mini} onClick={onCancel} disabled={state === "confirming"}>
              Cancel
            </button>
          </div>
        )}
        {settled && <div className={s.state}>{settled}</div>}
        {state === "failed" && error && (
          <div className={`${s.state} ${s.err}`} role="status">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
