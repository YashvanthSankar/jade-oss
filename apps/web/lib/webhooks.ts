import { ApiError, type WebhookBody, type WebhookDelivery, type WebhookEvent, type WebhookView } from "./api";

/**
 * Settings → Webhooks (Ruling 43), as data: the events a hook can pick, the create form's checks (the server
 * has the final word, including the private-address rules), and the plain words for delivery results.
 */

export const EVENT_OPTIONS: { id: WebhookEvent; label: string; desc: string }[] = [
  { id: "task.created", label: "Task created", desc: "A new task, from anyone" },
  { id: "task.updated", label: "Task updated", desc: "Any change to a task, including completed, deleted and given to an agent" },
  { id: "task.completed", label: "Task completed", desc: "Moved to done" },
  { id: "task.deleted", label: "Task deleted", desc: "Moved to the Trash" },
  { id: "task.assigned_to_agent", label: "Given to an agent", desc: "An agent is assigned or claims it" },
  { id: "task.note_added", label: "Note added", desc: "A note, checkpoint or release reason on a task's timeline" },
  { id: "memory.created", label: "Memory added", desc: "A new project memory entry, from a person or an agent" },
  { id: "memory.updated", label: "Memory changed", desc: "Any change to a memory entry, including its status" },
  { id: "memory.status_changed", label: "Memory status", desc: "Approved, kept, archived, replaced or brought back" },
];
const LABEL = Object.fromEntries(EVENT_OPTIONS.map((e) => [e.id, e.label])) as Record<WebhookEvent, string>;
/** What a new hook starts with: everything but the noisy catch-all. */
export const DEFAULT_EVENTS: WebhookEvent[] = ["task.created", "task.completed", "task.deleted", "task.assigned_to_agent"];

export const URL_MAX = 2000;
/** A first check of a webhook URL: https, or http only for localhost / 127.0.0.1 (the server allows that outside production only). */
export function validWebhookUrl(raw: string): boolean {
  const t = raw.trim();
  if (!t || t.length > URL_MAX) return false;
  try {
    const u = new URL(t);
    if (u.username || u.password || u.hash) return false;
    if (u.protocol === "https:") return u.hostname.length > 0;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const RESERVED = ["content-type", "content-length", "content-encoding", "transfer-encoding", "connection", "keep-alive", "host", "user-agent", "upgrade", "te", "trailer", "expect", "proxy-authorization", "cookie"];

/** Null when the custom header is fine (or not used); otherwise what to fix. Mirrors the server. */
export function headerIssue(name: string, value: string): string | null {
  const n = name.trim();
  if (!n && !value) return null;
  if (!HEADER_NAME_RE.test(n)) return "Use letters, digits and dashes for the header name.";
  if (RESERVED.includes(n.toLowerCase()) || n.toLowerCase().startsWith("jade-")) return `Jade sets ${n} itself.`;
  if (!value || value.length > 1000 || /[^\t\x20-\x7e]/.test(value)) return "Add a value on one line.";
  return null;
}

export interface HookForm {
  url: string;
  events: WebhookEvent[];
  /** The owner opened "Add a header" (or "Replace" when editing). */
  withHeader: boolean;
  headerName: string;
  headerValue: string;
  /** Editing only: the stored header stays as it is (its value is never shown, so it can't be prefilled). */
  keepHeader: boolean;
}
export const emptyHookForm = (): HookForm => ({ url: "", events: [...DEFAULT_EVENTS], withHeader: false, headerName: "", headerValue: "", keepHeader: false });
/** The edit form for a saved hook: its URL and events, and its header kept unless the owner replaces or removes it. */
export const hookFormFrom = (h: WebhookView): HookForm => ({ url: h.url, events: [...h.events], withHeader: false, headerName: "", headerValue: "", keepHeader: !!h.headerName });

/**
 * Restores from the Trash are sent as task.updated, never as task.deleted. A hook that picks Task deleted without
 * Task updated would see tasks vanish but never come back, so the form says so (Task updated stays a choice:
 * it is the noisy catch-all, so it isn't ticked for you).
 */
export const RESTORE_HINT = "A restore from the Trash is sent as Task updated. Pick it too if you need to see tasks come back.";
export const needsRestoreHint = (events: WebhookEvent[]) => events.includes("task.deleted") && !events.includes("task.updated");

/** Tokens belong in the custom header: a URL's ?query ends up in logs and in the list here. */
export const QUERY_TOKEN_HINT = "Put a token in the custom header, not in the URL: query strings end up in logs.";
export function hasQuery(raw: string): boolean {
  try {
    return new URL(raw.trim()).search.length > 1;
  } catch {
    return false;
  }
}

export function hookFormView(f: HookForm) {
  const urlOk = validWebhookUrl(f.url);
  const header = f.withHeader ? headerIssue(f.headerName, f.headerValue) : null;
  return { urlOk, headerIssue: header, canCreate: urlOk && f.events.length > 0 && !header, restoreHint: needsRestoreHint(f.events), queryHint: hasQuery(f.url) };
}

/**
 * What an edit sends (PATCH /v1/webhooks/:id): only what changed. A kept header is left out, a new one replaces it,
 * and a removed one is null. Empty when nothing changed.
 */
export function hookPatch(f: HookForm, h: WebhookView): Partial<WebhookBody> {
  const out: Partial<WebhookBody> = {};
  if (f.url.trim() !== h.url) out.url = f.url.trim();
  const events = EVENT_OPTIONS.map((e) => e.id).filter((id) => f.events.includes(id));
  if (events.length !== h.events.length || events.some((e) => !h.events.includes(e))) out.events = events;
  if (f.withHeader && f.headerName.trim()) out.header = { name: f.headerName.trim(), value: f.headerValue };
  else if (!f.keepHeader && h.headerName) out.header = null;
  return out;
}

export function hookBody(f: HookForm): WebhookBody {
  const body: WebhookBody = { url: f.url.trim(), events: EVENT_OPTIONS.map((e) => e.id).filter((id) => f.events.includes(id)) };
  if (f.withHeader && f.headerName.trim()) body.header = { name: f.headerName.trim(), value: f.headerValue };
  return body;
}

/** "All events", or the picked ones in the list's order. */
export function eventsLabel(events: WebhookEvent[]): string {
  if (EVENT_OPTIONS.every((e) => events.includes(e.id))) return "All events";
  return EVENT_OPTIONS.filter((e) => events.includes(e.id))
    .map((e) => LABEL[e.id])
    .join(", ");
}

/** Host and path, never the query (a receiver may keep a token there). */
export function endpointLabel(url: string): { host: string; path: string } {
  try {
    const u = new URL(url);
    return { host: u.host, path: u.pathname === "/" ? "" : u.pathname };
  } catch {
    return { host: url, path: "" };
  }
}

const ERROR_WORDS: Record<string, string> = {
  redirect: "Redirect, not followed",
  timeout: "Timed out after 10 s",
  dns: "Host not found",
  connection: "Couldn't connect",
  tls: "TLS certificate problem",
  blocked: "Private address, refused",
  network: "Network error",
  secret_unreadable: "Secret can't be read",
  disabled: "Cancelled: webhook turned off",
};

/** One delivery result in a few words: "200", "HTTP 503", "Timed out after 10 s". */
export function resultText(d: Pick<WebhookDelivery, "status" | "statusCode" | "errorClass">): string {
  if (d.status === "delivered") return d.statusCode ? `${d.statusCode} OK` : "Delivered";
  if (d.errorClass === "http_status" && d.statusCode) return `HTTP ${d.statusCode}`;
  if (d.errorClass === "redirect" && d.statusCode) return `${d.statusCode} · ${ERROR_WORDS.redirect}`;
  return (d.errorClass && ERROR_WORDS[d.errorClass]) || (d.statusCode ? `HTTP ${d.statusCode}` : "Failed");
}

export const STATUS_WORD: Record<WebhookDelivery["status"], string> = { delivered: "Delivered", pending: "Retrying", failed: "Failed" };

export const eventLabel = (event: string) => (event === "webhook.test" ? "Test" : (LABEL[event as WebhookEvent] ?? event));

/** The list's "last delivery" cell. */
export function lastDeliveryText(h: WebhookView): { tone: "ok" | "bad" | "wait" | "none"; text: string } {
  const d = h.lastDelivery;
  if (!d) return { tone: "none", text: "No deliveries yet" };
  const tone = d.status === "delivered" ? "ok" : d.status === "pending" ? "wait" : "bad";
  return { tone, text: d.status === "pending" ? `Retrying · ${resultText({ ...d, status: "failed" })}` : resultText(d) };
}

/** Plain words for a webhook request that failed. The server's 400 message (URL or header) is shown as is. */
export function webhookError(e: unknown, fallback = "Something went wrong. Try again."): string {
  if (e instanceof ApiError) {
    const m = (e.body as { message?: unknown } | null)?.message;
    if (e.status === 400 && typeof m === "string" && m.length < 200) return m;
    if (e.status === 400) return "Check the URL, the events and the header.";
    if (e.status === 403) return "Only the workspace owner can manage webhooks.";
    if (e.status === 404) return "That webhook is gone. Reload the page.";
    if (e.status === 409 && (e.body as { code?: unknown } | null)?.code === "disabled") return "This webhook is off. Turn it on first.";
    if (e.status === 429) return "Too many tests in a minute. Wait a moment.";
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
  }
  return fallback;
}
