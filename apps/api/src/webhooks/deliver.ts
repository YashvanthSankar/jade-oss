import type { Actor } from "@jade/core";
import { and, desc, eq, inArray, lte, ne, notInArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { webhookOutbox, webhooks } from "../db/schema.js";
import { BlockedUrlError, type FetchFunction, guardedFetch, type Resolver } from "../net/outbound.js";
import { TEST_EVENT, type WebhookPayload } from "./events.js";
import { checkWebhookUrl, type HookRow, openSecrets, PRIVATE_URL } from "./hooks.js";
import { actorView, workspaceView } from "./outbox.js";
import { LEGACY_HEADER_PREFIXES, SIGNATURE_HEADER, signatureHeader } from "./signing.js";

/**
 * Sending webhooks (Ruling 43). The worker leases hooks that have due deliveries (FOR UPDATE SKIP LOCKED,
 * so two workers never take the same hook, and one hook has one delivery in flight at a time), sends the
 * oldest due one, and records the result: delivered on 2xx; otherwise retried with exponential backoff and
 * jitter, and failed once the next try would fall more than 24 h after the event. Every request goes
 * through the shared outbound guard (pinned DNS, private addresses refused, no redirects) with a 10 s limit.
 * Nothing here ever logs a secret, a header value, a URL or a response body.
 */

export const USER_AGENT = "Jade-Webhooks/1";
export const ATTEMPT_TIMEOUT_MS = 10_000;
export const GIVE_UP_AFTER_MS = 24 * 3600_000;
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 2 * 3600_000;
/** A lease outlives the longest attempt by far; a worker that dies mid-attempt frees its hook after this. */
export const LEASE_MS = 60_000;
/** Finished deliveries kept per hook (the delivery log). */
export const LOG_KEEP = 50;

export type ErrorClass = "http_status" | "redirect" | "timeout" | "dns" | "connection" | "tls" | "blocked" | "network" | "secret_unreadable" | "disabled";

export interface DeliveryDeps {
  db: Db;
  masterKey: Buffer;
  nodeEnv: string;
  /** Tests inject DNS and the transport; production uses the system resolver and undici. */
  resolve?: Resolver;
  transport?: FetchFunction;
  now?: () => Date;
  random?: () => number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export interface AttemptResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  errorClass: ErrorClass | null;
  /** No retry will help (a blocked address, an unreadable secret). */
  permanent: boolean;
}

/** The delay before attempt `attempts + 1`: 30 s doubling per attempt, capped at 2 h, with ±25% jitter. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** The guarded fetch for webhook URLs: the request-time half of the SSRF guard. 3xx comes back unfollowed. */
export function webhookFetch(deps: Pick<DeliveryDeps, "nodeEnv" | "resolve" | "transport">): FetchFunction {
  return guardedFetch({
    nodeEnv: deps.nodeEnv,
    resolve: deps.resolve,
    transport: deps.transport,
    redirect: "manual",
    privateMessage: PRIVATE_URL,
    check: (url) => {
      const c = checkWebhookUrl(url.href, deps.nodeEnv);
      return c.ok ? { ok: true } : { ok: false, message: c.reason };
    },
  });
}

const TLS_CODE = /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/;

/** The error's class, walking its causes (undici wraps socket errors in "fetch failed"). Never its message. */
export function classify(err: unknown): { errorClass: ErrorClass; permanent: boolean } {
  for (let e = err as { name?: unknown; code?: unknown; cause?: unknown } | undefined, i = 0; e && i < 6; e = e.cause as typeof e, i++) {
    if (e instanceof BlockedUrlError) return { errorClass: "blocked", permanent: true };
    if (e.name === "TimeoutError" || e.name === "AbortError") return { errorClass: "timeout", permanent: false };
    const code = typeof e.code === "string" ? e.code : "";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") return { errorClass: "dns", permanent: false };
    if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT") return { errorClass: "timeout", permanent: false };
    if (TLS_CODE.test(code)) return { errorClass: "tls", permanent: false };
    if (/^(?:ECONN|EHOST|ENET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED)/.test(code)) return { errorClass: "connection", permanent: false };
  }
  return { errorClass: "network", permanent: false };
}

/** One POST with a hard time limit (DNS included). Reads only the status line: the body is dropped unread. */
export async function attempt(send: FetchFunction, url: string, init: { headers: Record<string, string>; body: string }, timeoutMs = ATTEMPT_TIMEOUT_MS): Promise<AttemptResult> {
  const started = performance.now();
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error("webhook attempt timed out");
      e.name = "TimeoutError";
      ctl.abort(e);
      reject(e);
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([send(url, { method: "POST", headers: init.headers, body: init.body, signal: ctl.signal }), limit]);
    const latencyMs = Math.round(performance.now() - started);
    await res.body?.cancel().catch(() => {});
    if (res.status >= 200 && res.status < 300) return { ok: true, statusCode: res.status, latencyMs, errorClass: null, permanent: false };
    return { ok: false, statusCode: res.status, latencyMs, errorClass: res.status >= 300 && res.status < 400 ? "redirect" : "http_status", permanent: false };
  } catch (err) {
    return { ok: false, statusCode: null, latencyMs: Math.round(performance.now() - started), ...classify(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** The signed request for one delivery. The body is the stored payload; `t` is the time of this attempt. */
export function requestFor(payload: WebhookPayload, secret: string, header: { name: string; value: string } | null, now: Date) {
  const body = JSON.stringify(payload);
  const t = Math.floor(now.getTime() / 1000);
  const signed = { event: payload.event, delivery: payload.id, signature: signatureHeader(secret, t, body) };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": USER_AGENT,
    "jade-event": signed.event,
    "jade-delivery": signed.delivery,
    [SIGNATURE_HEADER.toLowerCase()]: signed.signature,
  };
  // The same three under the old names, identical values, for receivers written before the rename (Ruling 51).
  for (const prefix of LEGACY_HEADER_PREFIXES) for (const [k, v] of Object.entries(signed)) headers[`${prefix}${k}`] = v;
  if (header) headers[header.name.toLowerCase()] = header.value;
  return { body, headers };
}

/**
 * Leases up to `limit` active hooks that have a due delivery and no live lease, in one short transaction.
 * FOR UPDATE SKIP LOCKED: a hook another worker is leasing right now is skipped, never waited on, and a
 * hook already leased (lease_until in the future) is not due. Returns each hook with its lease.
 */
export async function leaseHooks(db: Db, limit: number, now: Date, leaseMs = LEASE_MS): Promise<{ id: string; lease: Date }[]> {
  const lease = new Date(now.getTime() + leaseMs);
  const res = await db.execute(sql`
    WITH picked AS (
      SELECT w.id FROM webhooks w
      WHERE w.active
        AND (w.lease_until IS NULL OR w.lease_until < ${now.toISOString()}::timestamptz)
        AND EXISTS (
          SELECT 1 FROM webhook_outbox o
          WHERE o.webhook_id = w.id AND o.status = 'pending' AND o.next_attempt_at <= ${now.toISOString()}::timestamptz
        )
      ORDER BY w.lease_until NULLS FIRST, w.id
      LIMIT ${limit}
      FOR UPDATE OF w SKIP LOCKED
    )
    UPDATE webhooks SET lease_until = ${lease.toISOString()}::timestamptz
    FROM picked WHERE webhooks.id = picked.id
    RETURNING webhooks.id`);
  const rows = (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows) as { id: string }[];
  return rows.map((r) => ({ id: r.id, lease }));
}

type OutboxRow = typeof webhookOutbox.$inferSelect;

/** Records one attempt's result on a pending delivery (only if nobody else did meanwhile). */
async function finish(db: Db, row: OutboxRow, r: AttemptResult, now: Date, random: () => number): Promise<OutboxRow["status"]> {
  const attempts = row.attempts + 1;
  let status: "delivered" | "pending" | "failed" = r.ok ? "delivered" : "failed";
  let next = row.nextAttemptAt;
  if (!r.ok && !r.permanent) {
    next = new Date(now.getTime() + backoffMs(attempts, random));
    // Give up once the next try would land more than 24 h after the event.
    status = next.getTime() - row.createdAt.getTime() > GIVE_UP_AFTER_MS ? "failed" : "pending";
  }
  await db
    .update(webhookOutbox)
    .set({
      attempts,
      status,
      lastAttemptAt: now,
      statusCode: r.statusCode,
      latencyMs: r.latencyMs,
      errorClass: r.errorClass,
      nextAttemptAt: next,
      completedAt: status === "pending" ? null : now,
    })
    .where(and(eq(webhookOutbox.id, row.id), eq(webhookOutbox.status, "pending"), eq(webhookOutbox.attempts, row.attempts)));
  return status;
}

/** Keeps the newest LOG_KEEP finished deliveries of a hook (pending ones always stay). */
export async function pruneLog(db: Db, webhookId: string): Promise<void> {
  const keep = db
    .select({ id: webhookOutbox.id })
    .from(webhookOutbox)
    .where(and(eq(webhookOutbox.webhookId, webhookId), ne(webhookOutbox.status, "pending")))
    .orderBy(desc(webhookOutbox.id))
    .limit(LOG_KEEP);
  await db.delete(webhookOutbox).where(and(eq(webhookOutbox.webhookId, webhookId), ne(webhookOutbox.status, "pending"), notInArray(webhookOutbox.id, keep)));
}

/**
 * Sends the oldest due delivery of a hook this worker holds the lease on, records the result, and gives
 * the lease back. A hook deleted or disabled meanwhile sends nothing. Returns what happened (for tests).
 */
export async function deliverLeased(deps: DeliveryDeps, send: FetchFunction, hook: { id: string; lease: Date }): Promise<OutboxRow["status"] | null> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  try {
    const [row] = await db.select().from(webhooks).where(and(eq(webhooks.id, hook.id), eq(webhooks.active, true)));
    if (!row) return null;
    const at = now();
    const [due] = await db
      .select()
      .from(webhookOutbox)
      .where(and(eq(webhookOutbox.webhookId, hook.id), eq(webhookOutbox.status, "pending"), lte(webhookOutbox.nextAttemptAt, at)))
      .orderBy(webhookOutbox.id)
      .limit(1);
    if (!due) return null;
    const result = await send1(deps, send, row, due.payload as WebhookPayload, at);
    const status = await finish(db, due, result, now(), deps.random ?? Math.random);
    if (!result.ok) {
      deps.log?.(`webhook: delivery ${due.deliveryId} hook=${hook.id} attempt=${due.attempts + 1} class=${result.errorClass} status=${result.statusCode ?? "-"} → ${status}`);
    }
    if (status !== "pending") await pruneLog(db, hook.id);
    return status;
  } finally {
    await db
      .update(webhooks)
      .set({ leaseUntil: null })
      .where(and(eq(webhooks.id, hook.id), eq(webhooks.leaseUntil, hook.lease)));
  }
}

async function send1(deps: DeliveryDeps, send: FetchFunction, hook: HookRow, payload: WebhookPayload, at: Date): Promise<AttemptResult> {
  const opened = openSecrets(deps.masterKey, hook);
  if (!opened) return { ok: false, statusCode: null, latencyMs: 0, errorClass: "secret_unreadable", permanent: true };
  const req = requestFor(payload, opened.secret, opened.header, at);
  return attempt(send, hook.url, req, deps.timeoutMs ?? ATTEMPT_TIMEOUT_MS);
}

/** One delivery as the log shows it. Never the payload's secrets (it has none) or a response body. */
export const logView = (r: OutboxRow) => ({
  id: r.deliveryId,
  event: r.event,
  status: r.status,
  attempts: r.attempts,
  statusCode: r.statusCode,
  latencyMs: r.latencyMs,
  errorClass: r.errorClass,
  createdAt: r.createdAt.toISOString(),
  lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null,
  nextAttemptAt: r.status === "pending" ? r.nextAttemptAt.toISOString() : null,
});

/**
 * "Send test": one signed `webhook.test` delivery right now, from the API, through the same guard, with no
 * retries. It goes into the delivery log like any other. `task` is null in a test payload.
 */
export async function sendTest(deps: DeliveryDeps, hook: HookRow, actor: Actor): Promise<ReturnType<typeof logView>> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const at = now();
  const deliveryId = crypto.randomUUID();
  const payload: WebhookPayload = {
    id: deliveryId,
    event: TEST_EVENT,
    createdAt: at.toISOString(),
    workspace: await workspaceView(db, hook.workspaceId),
    actor: await actorView(db, actor),
    task: null,
  };
  const r = await send1(deps, webhookFetch(deps), hook, payload, at);
  const [row] = await db
    .insert(webhookOutbox)
    .values({
      workspaceId: hook.workspaceId,
      webhookId: hook.id,
      deliveryId,
      event: TEST_EVENT,
      payload,
      status: r.ok ? "delivered" : "failed",
      attempts: 1,
      nextAttemptAt: at,
      lastAttemptAt: at,
      statusCode: r.statusCode,
      latencyMs: r.latencyMs,
      errorClass: r.errorClass,
      createdAt: at,
      completedAt: now(),
    })
    .returning();
  await pruneLog(db, hook.id);
  return logView(row!);
}

/** Disabling a hook cancels what it still had to send: those deliveries are marked failed ("disabled"). */
export async function cancelPending(db: Pick<Db, "update">, webhookIds: string[], now: Date): Promise<void> {
  if (!webhookIds.length) return;
  await db
    .update(webhookOutbox)
    .set({ status: "failed", errorClass: "disabled", completedAt: now })
    .where(and(inArray(webhookOutbox.webhookId, webhookIds), eq(webhookOutbox.status, "pending")));
}

export interface DeliveryLoop {
  /** Look for due deliveries now (the outbox NOTIFY calls this). */
  wake(): void;
  /** Stops leasing and resolves once every delivery in flight has finished (each takes at most ~10 s). */
  stop(): Promise<void>;
}

/**
 * The worker's delivery loop: keeps up to `concurrency` hooks in flight (one delivery each), leasing more as
 * slots free up, every `pollMs`, and at once when woken. A failed lease or delivery is reported to `onError`
 * and the loop carries on.
 */
export function startDeliveryLoop(deps: DeliveryDeps, opts: { concurrency?: number; pollMs?: number; onError?: (err: unknown) => void } = {}): DeliveryLoop {
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const pollMs = opts.pollMs ?? 1000;
  const now = deps.now ?? (() => new Date());
  const send = webhookFetch(deps);
  const inflight = new Set<Promise<unknown>>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ticking: Promise<void> | null = null;
  let again = false;

  const schedule = (ms: number) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => void tick(), ms);
  };
  const tick = async (): Promise<void> => {
    if (stopped) return;
    if (ticking) {
      again = true;
      return;
    }
    ticking = (async () => {
      try {
        const free = concurrency - inflight.size;
        if (free <= 0) return;
        const leased = await leaseHooks(deps.db, free, now());
        for (const h of leased) {
          const p: Promise<unknown> = deliverLeased(deps, send, h)
            .catch((err) => opts.onError?.(err))
            .finally(() => {
              inflight.delete(p);
              schedule(0); // a slot is free, and this hook may have more due
            });
          inflight.add(p);
        }
      } catch (err) {
        opts.onError?.(err);
      }
    })();
    await ticking;
    ticking = null;
    if (again) {
      again = false;
      schedule(0);
    } else {
      schedule(pollMs);
    }
  };
  schedule(0);
  return {
    wake: () => schedule(0),
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await ticking;
      await Promise.all([...inflight]);
    },
  };
}
