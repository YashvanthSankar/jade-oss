import type { UIMessage } from "ai";
import { ApiError, type AiSettings } from "./api";

/**
 * Ask Jade, as data: what each streamed message part renders as, the state of a confirmation card,
 * the model label and plain words for chat errors. No React here, so it can be tested on its own.
 */

export interface ReceiptData {
  groupId: string;
  summary: string;
  entities: { type: "task" | "project"; id: string; ref?: string }[];
  confirmedKey?: string;
}

export type ChatItem =
  | { kind: "text"; key: string; text: string }
  | { kind: "receipt"; key: string; receipt: ReceiptData }
  /** callId: the card's own tool call. Card state is keyed by it, never by confirmationKey (which repeats). */
  | { kind: "confirm"; key: string; callId: string; confirmationKey: string; summary: string; tool: string }
  | { kind: "note"; key: string; text: string }
  | { kind: "working"; key: string; label: string };

type Part = UIMessage["parts"][number];
type ToolPart = { type: string; toolCallId?: string; state?: string; input?: unknown; output?: unknown; errorText?: string };

const isToolPart = (p: Part): p is Part & ToolPart => p.type.startsWith("tool-") || p.type === "dynamic-tool";
const toolName = (p: ToolPart & { toolName?: string }) => (p.type === "dynamic-tool" ? (p.toolName ?? "tool") : p.type.slice(5));

const WORKING: Record<string, string> = {
  search_tasks: "Looking through your tasks",
  get_task: "Reading the task",
  create_task: "Adding the task",
  update_task: "Updating",
  complete_task: "Completing",
  move_task: "Moving",
  delete_task: "Checking the delete",
  create_project: "Adding the project",
  undo_change: "Undoing",
};

export function isReceipt(o: unknown): o is ReceiptData {
  const r = o as Partial<ReceiptData> | null;
  return !!r && typeof r.groupId === "string" && typeof r.summary === "string" && Array.isArray(r.entities);
}
const isAsk = (o: unknown): o is { needsConfirmation: true; confirmationKey: string; summary: string } => {
  const r = o as { needsConfirmation?: unknown; confirmationKey?: unknown; summary?: unknown } | null;
  return !!r && r.needsConfirmation === true && typeof r.confirmationKey === "string" && typeof r.summary === "string";
};

/** What one message renders as, in order. Read-tool results stay hidden; their work shows while it runs. */
export function chatItems(m: UIMessage): ChatItem[] {
  const out: ChatItem[] = [];
  m.parts.forEach((p, i) => {
    const key = `${m.id}:${i}`;
    if (p.type === "text") {
      if (p.text.trim()) out.push({ kind: "text", key, text: p.text });
      return;
    }
    if (!isToolPart(p)) return;
    const name = toolName(p as ToolPart & { toolName?: string });
    if (p.state === "input-streaming" || p.state === "input-available") {
      out.push({ kind: "working", key, label: WORKING[name] ?? "Working" });
      return;
    }
    if (p.state === "output-error") {
      out.push({ kind: "note", key, text: "That step didn't work." });
      return;
    }
    if (p.state !== "output-available") return;
    const o = p.output;
    if (isReceipt(o)) out.push({ kind: "receipt", key, receipt: o });
    else if (isAsk(o)) out.push({ kind: "confirm", key, callId: p.toolCallId ?? key, confirmationKey: o.confirmationKey, summary: o.summary, tool: name });
    else if ((o as { conflicts?: unknown } | null)?.conflicts) out.push({ kind: "note", key, text: "Nothing was undone: those fields were changed since." });
  });
  return out;
}

/** Index of each message with a receipt that used `key`, and of each message asking for `key`. */
function partsWithKey(messages: UIMessage[], key: string) {
  const asks: number[] = [];
  const receipts: number[] = [];
  messages.forEach((m, i) => {
    for (const p of m.parts) {
      if (!isToolPart(p) || p.state !== "output-available") continue;
      if (isReceipt(p.output) && p.output.confirmedKey === key) receipts.push(i);
      else if (isAsk(p.output) && p.output.confirmationKey === key) asks.push(i);
    }
  });
  return { asks, receipts };
}

export type LocalConfirm = "confirming" | "confirmed" | "cancelled" | "failed";
export type ConfirmState = "open" | LocalConfirm | "done" | "stale";

/**
 * A confirmation card's state. The same call (same key) can be asked more than once, so a card is done
 * only when a receipt with its key comes AFTER its own message and no newer card asked for that key
 * first (that receipt then belongs to the newer card). Else what the person did on THIS card (`local`,
 * keyed by its tool-call id); else stale if the conversation moved on; else open.
 */
export function confirmState(key: string, messageIndex: number, messages: UIMessage[], local: LocalConfirm | undefined): ConfirmState {
  const { asks, receipts } = partsWithKey(messages, key);
  const nextAsk = asks.find((i) => i > messageIndex) ?? Infinity;
  if (receipts.some((r) => r > messageIndex && r <= nextAsk)) return "done";
  if (local) return local;
  if (messages.slice(messageIndex + 1).some((m) => m.role === "user")) return "stale";
  return "open";
}

/** Clear and log out: drop this browser's remembered card and receipt states. */
export function forgetChatState(storage: Pick<Storage, "length" | "key" | "removeItem"> | null | undefined): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && (k.startsWith("jade:confirm:") || k.startsWith("jade:receipt:"))) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    // private mode: nothing was stored
  }
}

/** The follow-up Confirm sends, so the model repeats the gated call (the agreement is already recorded). */
export const CONFIRM_FOLLOW_UP = "Confirmed. Go ahead.";

/** "Sonnet 5.5 · your key" for claude-sonnet-5-5; other ids as they are. */
export function modelLabel(s: AiSettings | null): string {
  if (!s) return "";
  if (!s.hasKey || !s.model) return "No AI key";
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(s.model);
  const name = m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : s.model;
  return `${name} · your key`;
}

export type ChatProblem = { kind: "no_key" | "rate" | "signed_out" | "other"; text: string };

/** Plain words for a failed chat turn. Stream errors already carry the server's clean text. */
export function chatProblem(err: Error | undefined): ChatProblem | null {
  if (!err) return null;
  const status = (err as { statusCode?: unknown }).statusCode;
  if (status === 409) return { kind: "no_key", text: "Ask Jade needs an AI key first." };
  if (status === 429) return { kind: "rate", text: "That's a lot of messages in a minute. Try again shortly." };
  if (status === 401) return { kind: "signed_out", text: "You were signed out. Sign in again to keep chatting." };
  if (typeof status === "number") return { kind: "other", text: "Jade couldn't answer that. Try again in a moment." };
  if (err instanceof TypeError || /fetch|network/i.test(err.message)) return { kind: "other", text: "Couldn't reach Jade. Check your connection and try again." };
  return { kind: "other", text: err.message.length < 300 ? err.message : "Something went wrong. Try again in a moment." };
}

/** Plain words for a failed Confirm. */
export function confirmErrorText(e: unknown): string {
  // The server learns the card only once the reply is saved, at its end.
  if (e instanceof ApiError && e.status === 404) return "Not ready yet. Try again in a moment.";
  if (e instanceof ApiError && e.status === 0) return "Couldn't reach Jade. Try again.";
  if (e instanceof ApiError && e.status === 429) return "That's a lot in a minute. Try again shortly.";
  return "Couldn't confirm. Try again.";
}

/** Stored history as UI messages for useChat. */
export function toUiMessages(stored: { id: string; role: "user" | "assistant"; parts: unknown[] }[]): UIMessage[] {
  return stored.map((m) => ({ id: m.id, role: m.role, parts: m.parts as UIMessage["parts"] }));
}

/** The text of a user message (for re-filling the composer after a failed send). */
export function messageText(m: UIMessage | undefined): string {
  return (m?.parts ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
}
