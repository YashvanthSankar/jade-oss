import { randomBytes, randomInt } from "node:crypto";
import { and, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { Scope } from "@jade/core";
import { DEFAULT_SCOPES, createAgentKey } from "../agents/keys.js";
import { decryptSecret, encryptSecret, masterKeyFrom } from "../ai/crypto.js";
import { requireSession } from "../auth/middleware.js";
import { sameHash, secretHash } from "../auth/secrets.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { FREE_LIMITS } from "../billing/config.js";
import { assertKeyAllowed, assertWritable, billingUrl, planOf } from "../billing/gate.js";
import type { Db } from "../db/client.js";
import { agentKeys, connectRequests, members, projects, workspaces } from "../db/schema.js";
import { visibleProjectIds } from "../ops/access.js";
import { lockWorkspace } from "../ops/engine.js";
import { forbidden, notFound, OpsError, pgCode } from "../ops/errors.js";
import { clientIp, clientKey, rateKey } from "../net/clientIp.js";
import { createRateLimiter } from "../net/rateLimit.js";
import { parseBody } from "./http.js";

/**
 * `npx jadectl connect` (Task 35): connect every coding agent on a machine with one command, by device authorization
 * (RFC 8628 style). The CLI starts a request and polls; a signed-in person approves it on /connect, which makes one
 * agent key per tool through the usual key code (hashing, `jade_live_` prefix, Free's key limit). The keys go back to
 * the CLI on exactly one poll and are wiped from the server; nothing here ever logs a key, a device code or a user code.
 */

/** The agent tools the CLI can configure, in the order keys are made (Free's limit keeps the first ones). */
export const CONNECT_TOOLS = ["claude-code", "codex", "cursor"] as const;
export type ConnectTool = (typeof CONNECT_TOOLS)[number];
export const TOOL_LABEL: Record<ConnectTool, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };

/** How long a request waits for approval, and how long approved keys wait for the CLI's poll. */
export const CONNECT_EXPIRES_S = 600;
export const CONNECT_COLLECT_S = 300;
/** Seconds between polls the CLI is told to keep; polling faster answers slow_down. */
export const CONNECT_INTERVAL_S = 3;
/** Starts per client address per hour, and for the whole server per hour. */
export const CONNECT_STARTS_PER_HOUR = 10;
export const CONNECT_STARTS_GLOBAL_PER_HOUR = 500;
/** Polls per client address per hour (a full 10-minute wait at 3 s is 200). */
export const CONNECT_POLLS_PER_HOUR = 1200;
/** Code look-ups, approvals and denials per signed-in person per 10 minutes (stops guessing user codes). */
export const CONNECT_CHECKS_PER_10_MIN = 30;

/** No vowels (no words), no 0/O, 1/I/L, 5/S or U/V look-alikes. 25 symbols, 8 of them: about 37 bits. */
const CODE_ALPHABET = "BCDFGHJKMNPQRTWXYZ2346789";
export const newUserCode = () => Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]).join("");
/** "bcdf-ghjk", "BCDFGHJK", " BCDF GHJK " → "BCDFGHJK"; null when it can't be a user code. */
export function normalizeUserCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 32) return null;
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z0-9]{8}$/.test(s) ? s : null;
}
export const showUserCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;

/** A hostname as shown to people: printable, no control or bidi characters, at most 64 characters. */
const Hostname = z
  .string()
  .transform((s) => s.replace(/[^\p{L}\p{N}._ -]/gu, "").trim().slice(0, 64))
  .pipe(z.string().min(1));

export const StartBody = z.object({
  client_name: z.string().trim().min(1).max(40).optional(),
  hostname: Hostname,
  tools: z.array(z.enum(CONNECT_TOOLS)).min(1).max(CONNECT_TOOLS.length),
});
export const PollBody = z.object({ device_code: z.string().min(20).max(200) });

/** Approve: which workspace, which projects (a list, or all including future ones) and what access. */
export const ApproveBody = z
  .object({
    code: z.string().min(8).max(32),
    /** The code as the person typed it from their terminal: required when the request came from another network. */
    confirmCode: z.string().max(32).optional(),
    workspaceId: z.uuid(),
    allProjects: z.boolean().optional(),
    projectIds: z.array(z.uuid()).max(200).optional(),
    scopes: z.array(Scope).min(1).max(3).optional(),
  })
  .refine((b) => (b.allProjects ? !b.projectIds?.length : (b.projectIds?.length ?? 0) > 0), {
    message: "give projectIds, or allProjects: true (not both)",
    path: ["projectIds"],
  });
export const DenyBody = z.object({ code: z.string().min(8).max(32) });

type Row = typeof connectRequests.$inferSelect;
interface Sealed {
  keys: { tool: ConnectTool; name: string; key: string }[];
}

const aad = (id: string) => `connect:${id}`;

/**
 * Ends a request that ran out of time: a pending one just expires; an approved one whose keys were never collected
 * has them revoked (nobody holds them) and its sealed copy wiped. Call inside a transaction holding the row.
 */
async function expire(tx: Db, r: Row, now: Date): Promise<void> {
  if (r.status === "approved" && r.keyIds.length) {
    await tx.update(agentKeys).set({ revokedAt: now }).where(and(inArray(agentKeys.keyId, r.keyIds), isNull(agentKeys.revokedAt)));
  }
  await tx.update(connectRequests).set({ status: "expired", keysCiphertext: null, keysIv: null, keysTag: null }).where(eq(connectRequests.id, r.id));
}

/**
 * The worker's sweep: expires requests past their time (revoking keys never collected) and deletes rows older than a
 * day. Returns how many requests it expired.
 */
export async function sweepConnectRequests(db: Db, now: Date): Promise<number> {
  let n = 0;
  const due = await db
    .select({ id: connectRequests.id })
    .from(connectRequests)
    .where(and(inArray(connectRequests.status, ["pending", "approved"]), lte(connectRequests.expiresAt, now)))
    .limit(500);
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      const [r] = await tx.select().from(connectRequests).where(eq(connectRequests.id, id)).for("update");
      if (!r || !["pending", "approved"].includes(r.status) || r.expiresAt > now) return;
      await expire(tx, r, now);
      n++;
    });
  }
  await db.delete(connectRequests).where(lt(connectRequests.createdAt, new Date(now.getTime() - 24 * 3_600_000)));
  return n;
}

/**
 * The CLI's side, public and with no cookie: POST /v1/connect/start and /v1/connect/poll. Mounted outside /v1's
 * Origin (CSRF) check, which a command-line client can't pass; nothing here acts for a signed-in person.
 */
export function connectDeviceRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const master = masterKeyFrom(env.JADE_MASTER_KEY);
  const startIp = createRateLimiter({ max: CONNECT_STARTS_PER_HOUR, windowMs: 3_600_000, now: deps.now });
  const startAll = createRateLimiter({ max: CONNECT_STARTS_GLOBAL_PER_HOUR, windowMs: 3_600_000, now: deps.now });
  const pollIp = createRateLimiter({ max: CONNECT_POLLS_PER_HOUR, windowMs: 3_600_000, now: deps.now });
  const limit = bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  const app = new Hono<AppEnv>();
  const tooMany = (c: Context, wait: number) => {
    c.header("Retry-After", String(wait));
    return c.json({ error: "rate_limited" }, 429);
  };

  app.post("/start", limit, async (c) => {
    c.header("Cache-Control", "no-store");
    const from = clientIp(c, env.TRUSTED_PROXY_CIDRS);
    const ip = rateKey(from);
    const w1 = startIp.take(`connect:${ip}`);
    if (w1 > 0) return tooMany(c, w1);
    const w2 = startAll.take("connect:all");
    if (w2 > 0) {
      startIp.release(`connect:${ip}`);
      return tooMany(c, w2);
    }
    const body = await parseBody(c, StartBody);
    const deviceCode = randomBytes(32).toString("base64url");
    const t = now();
    // A fresh user code; on the rare clash with an open one, the unique index refuses and we draw again.
    for (let attempt = 0; ; attempt++) {
      const userCode = newUserCode();
      try {
        await db.insert(connectRequests).values({
          deviceCodeHash: secretHash(env.AGENT_KEY_PEPPER, "connect", deviceCode),
          userCode,
          clientName: body.client_name ?? "jadectl",
          hostname: body.hostname,
          tools: [...new Set(body.tools)],
          clientIp: from.slice(0, 64),
          clientNet: ip.slice(0, 64),
          createdAt: t,
          expiresAt: new Date(t.getTime() + CONNECT_EXPIRES_S * 1000),
        });
        const shown = showUserCode(userCode);
        return c.json({
          device_code: deviceCode,
          user_code: shown,
          verification_url: `${env.WEB_ORIGIN.replace(/\/$/, "")}/connect?code=${shown}`,
          expires_in: CONNECT_EXPIRES_S,
          interval: CONNECT_INTERVAL_S,
        });
      } catch (err) {
        if (attempt >= 4 || pgCode(err) !== "23505") throw err;
      }
    }
  });

  app.post("/poll", limit, async (c) => {
    c.header("Cache-Control", "no-store");
    const wait = pollIp.take(`poll:${clientKey(c, env.TRUSTED_PROXY_CIDRS)}`);
    if (wait > 0) return tooMany(c, wait);
    const parsed = PollBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const hash = secretHash(env.AGENT_KEY_PEPPER, "connect", parsed.data.device_code);
    const t = now();
    const out = await db.transaction(async (tx) => {
      const [r] = await tx.select().from(connectRequests).where(eq(connectRequests.deviceCodeHash, hash)).for("update");
      // Unknown, collected and expired all read the same: start again.
      if (!r || !sameHash(r.deviceCodeHash, hash) || r.status === "consumed" || r.status === "expired") return { error: "expired_token" } as const;
      if ((r.status === "pending" || r.status === "approved") && r.expiresAt <= t) {
        await expire(tx, r, t);
        return { error: "expired_token" } as const;
      }
      if (r.status === "denied") return { error: "access_denied" } as const;
      if (r.status === "pending") {
        const tooSoon = r.lastPolledAt && t.getTime() - r.lastPolledAt.getTime() < (CONNECT_INTERVAL_S - 1) * 1000;
        await tx.update(connectRequests).set({ lastPolledAt: t }).where(eq(connectRequests.id, r.id));
        return { error: tooSoon ? "slow_down" : "authorization_pending" } as const;
      }
      // Approved: open the sealed keys, hand them over once, wipe them.
      if (!r.keysCiphertext || !r.keysIv || !r.keysTag) return { error: "expired_token" } as const;
      const sealed = JSON.parse(decryptSecret(master, aad(r.id), { ciphertext: r.keysCiphertext, iv: r.keysIv, tag: r.keysTag })) as Sealed;
      await tx.update(connectRequests).set({ status: "consumed", keysCiphertext: null, keysIv: null, keysTag: null }).where(eq(connectRequests.id, r.id));
      const [ws] = r.workspaceId ? await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, r.workspaceId)) : [];
      return { ok: { keys: sealed.keys, skipped: r.skipped, workspace: ws?.name ?? null } } as const;
    });
    if ("error" in out) return c.json({ error: out.error }, 400);
    return c.json({
      keys: out.ok.keys,
      skipped: out.ok.skipped.map((s) => ({ ...s, message: skipText(s.reason) })),
      workspace: out.ok.workspace,
      server: env.WEB_ORIGIN.replace(/\/$/, ""),
    });
  });
  return app;
}

const skipText = (reason: string) =>
  reason === "plan_limit" ? `Free includes ${FREE_LIMITS.keys} agent keys. Revoke one or upgrade to Pro to connect this tool too.` : "Not connected.";

/**
 * The browser's side (/connect), for signed-in people, behind /v1's Origin check: look a code up, approve it (keys
 * are made in the chosen workspace by the approver, who must be allowed to make keys there) or deny it.
 */
export function connectRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const master = masterKeyFrom(env.JADE_MASTER_KEY);
  const checks = createRateLimiter({ max: CONNECT_CHECKS_PER_10_MIN, windowMs: 600_000, now: deps.now });
  const app = new Hono<AppEnv>();
  app.use("*", requireSession(deps));
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const wait = checks.take(`connect:${c.var.who.userId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    await next();
  });

  /** Whether the approver is on the network the CLI started from (same IPv4 address, or same IPv6 /64). */
  const sameNetwork = (c: Context, r: Row) => !!r.clientNet && clientKey(c, env.TRUSTED_PROXY_CIDRS) === r.clientNet;

  /** The open (pending, unexpired) request with this code, or null. */
  const open = async (q: Pick<Db, "select">, code: unknown, lock = false) => {
    const userCode = normalizeUserCode(code);
    if (!userCode) return null;
    const base = q
      .select()
      .from(connectRequests)
      .where(and(eq(connectRequests.userCode, userCode), eq(connectRequests.status, "pending"), sql`${connectRequests.expiresAt} > ${now().toISOString()}::timestamptz`));
    const [r] = lock ? await base.for("update") : await base;
    return r ?? null;
  };

  app.get("/request", async (c) => {
    const r = await open(db, c.req.query("code"));
    if (!r) return c.json({ error: "not_found" }, 404);
    const { userId, actor } = c.var.who;
    const list = await db
      .select({ id: workspaces.id, name: workspaces.name, role: members.role })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(eq(members.userId, userId))
      .orderBy(members.createdAt, members.workspaceId);
    const out = [];
    for (const w of list) {
      const role = w.role as "owner" | "member" | "viewer";
      const who = { type: "user" as const, userId, workspaceId: w.id, role };
      let canApprove: boolean = role !== "viewer";
      let reason: string | null = role === "viewer" ? "viewer" : null;
      if (canApprove) {
        try {
          await assertWritable(db, who);
        } catch (e) {
          if (!(e instanceof OpsError)) throw e;
          canApprove = false;
          reason = "read_only";
        }
      }
      let keysLeft: number | null = null;
      if ((await planOf(db, w.id)) === "free") {
        const active = await db.select({ keyId: agentKeys.keyId }).from(agentKeys).where(and(eq(agentKeys.workspaceId, w.id), isNull(agentKeys.revokedAt)));
        keysLeft = Math.max(0, FREE_LIMITS.keys - active.length);
      }
      const ids = new Set(await visibleProjectIds(db, who));
      const ps = (await db.select({ id: projects.id, key: projects.key, name: projects.name, archivedAt: projects.archivedAt }).from(projects).where(eq(projects.workspaceId, w.id)))
        .filter((p) => ids.has(p.id) && !p.archivedAt)
        .map(({ id, key, name }) => ({ id, key, name }))
        .sort((a, b) => a.key.localeCompare(b.key));
      out.push({ id: w.id, name: w.name, role, active: actor?.workspaceId === w.id, canApprove, reason, keysLeft, projects: ps });
    }
    return c.json({
      request: {
        code: showUserCode(r.userCode),
        hostname: r.hostname,
        clientName: r.clientName,
        tools: r.tools,
        expiresAt: r.expiresAt,
        sameNetwork: sameNetwork(c, r),
      },
      workspaces: out,
      upgradeUrl: billingUrl(env.WEB_ORIGIN),
    });
  });

  app.post("/approve", async (c) => {
    const body = await parseBody(c, ApproveBody);
    const { userId } = c.var.who;
    const t = now();
    const result = await db.transaction(async (tx) => {
      const r = await open(tx, body.code, true);
      if (!r) throw notFound("connect request");
      // From another network (a link someone sent?): the person must type the code their own terminal shows.
      const typed = body.confirmCode === undefined ? null : normalizeUserCode(body.confirmCode);
      if (body.confirmCode !== undefined && typed !== r.userCode) throw new OpsError("validation", "the code doesn't match", [{ path: ["confirmCode"], message: "mismatch" }]);
      if (!sameNetwork(c, r) && typed !== r.userCode) throw new OpsError("validation", "type the code", [{ path: ["confirmCode"], message: "required" }]);
      const [m] = await tx.select({ role: members.role }).from(members).where(and(eq(members.workspaceId, body.workspaceId), eq(members.userId, userId)));
      // Not a member there, or a viewer: same rule as making a key on the Agents page.
      if (!m || m.role === "viewer") throw forbidden("only owners and members can connect agents");
      const actor = { type: "user" as const, userId, workspaceId: body.workspaceId, role: m.role as "owner" | "member" };
      await lockWorkspace(tx, actor.workspaceId);
      await assertWritable(tx, actor);
      const allProjects = body.allProjects === true;
      const projectIds = allProjects ? [] : [...new Set(body.projectIds)];
      const visible = new Set(await visibleProjectIds(tx, actor));
      if (projectIds.some((id) => !visible.has(id))) throw notFound("project");
      const scopes = body.scopes ? [...new Set(body.scopes)] : DEFAULT_SCOPES;
      const made: { tool: ConnectTool; name: string; key: string; keyId: string }[] = [];
      const skipped: { tool: string; reason: string }[] = [];
      for (const tool of r.tools as ConnectTool[]) {
        try {
          await assertKeyAllowed(tx, actor.workspaceId);
        } catch (e) {
          // Free's key limit: make what fits; with nothing made, refuse the approval (the request stays open).
          const limit = e instanceof OpsError && (e.details as { kind?: string } | undefined)?.kind === "plan_limit";
          if (!limit || !made.length) throw e;
          skipped.push({ tool, reason: "plan_limit" });
          continue;
        }
        const name = `${TOOL_LABEL[tool] ?? tool} on ${r.hostname}`.slice(0, 100);
        const k = await createAgentKey(tx, actor.workspaceId, { name, projectIds, allProjects, scopes }, { pepper: env.AGENT_KEY_PEPPER, now, createdBy: userId });
        made.push({ tool, name, key: k.key, keyId: k.keyId });
      }
      const sealed = encryptSecret(master, aad(r.id), JSON.stringify({ keys: made.map(({ tool, name, key }) => ({ tool, name, key })) } satisfies Sealed));
      await tx
        .update(connectRequests)
        .set({
          status: "approved",
          workspaceId: actor.workspaceId,
          createdBy: userId,
          approvedAt: t,
          expiresAt: new Date(t.getTime() + CONNECT_COLLECT_S * 1000),
          keyIds: made.map((k) => k.keyId),
          skipped,
          keysCiphertext: sealed.ciphertext,
          keysIv: sealed.iv,
          keysTag: sealed.tag,
        })
        .where(eq(connectRequests.id, r.id));
      return { made, skipped, hostname: r.hostname };
    });
    return c.json({
      hostname: result.hostname,
      created: result.made.map(({ tool, name, keyId }) => ({ tool, name, keyId })),
      skipped: result.skipped.map((s) => ({ ...s, name: TOOL_LABEL[s.tool as ConnectTool] ?? s.tool, message: skipText(s.reason) })),
      upgradeUrl: billingUrl(env.WEB_ORIGIN),
    });
  });

  app.post("/deny", async (c) => {
    const body = await parseBody(c, DenyBody);
    const done = await db.transaction(async (tx) => {
      const r = await open(tx, body.code, true);
      if (!r) return false;
      await tx.update(connectRequests).set({ status: "denied", createdBy: c.var.who.userId }).where(eq(connectRequests.id, r.id));
      return true;
    });
    if (!done) return c.json({ error: "not_found" }, 404);
    return c.body(null, 204);
  });
  return app;
}
