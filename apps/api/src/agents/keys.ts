import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { Actor } from "@jade/core";
import { Scope } from "@jade/core";
import type { Db } from "../db/client.js";
import { agentKeys, members } from "../db/schema.js";
import { visibleProjectIds } from "../ops/access.js";

type AgentActor = Extract<Actor, { type: "agent" }>;
type ScopeName = AgentActor["scopes"][number];

export const DEFAULT_SCOPES: ScopeName[] = ["tasks:read", "tasks:write"];
export const ALL_SCOPES: readonly ScopeName[] = Scope.options;

const PREFIX = "jade_live_";
/**
 * Prefixes of keys made under an earlier name (Ruling 51): they keep working, same id and secret. scripts/rebrand.mjs
 * adds the old prefix here on a rename.
 */
export const LEGACY_PREFIXES = ["stw_live_"]; // rebrand:legacy=key
const ID_LEN = 16; // base32 chars (80 bits)
const SECRET_LEN = 43; // 32 bytes as base64url
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const LAST_USED_EVERY_MS = 60_000;

/**
 * The shape: jade_live_<16 base32 lowercase>_<43 base64url> (or a legacy prefix). The secret may contain "_", so
 * split by position.
 */
const KEY_RE = new RegExp(`^(?:${[PREFIX, ...LEGACY_PREFIXES].join("|")})([a-z2-7]{${ID_LEN}})_([A-Za-z0-9_-]{${SECRET_LEN}})$`);

export interface KeyOpts {
  pepper: string;
  now?: () => Date;
}

const hmac = (pepper: string, secret: string) => createHmac("sha256", pepper).update(secret).digest();

function newKeyId(): string {
  const b = randomBytes(10); // 80 bits -> 16 base32 chars
  let bits = 0n;
  for (const x of b) bits = (bits << 8n) | BigInt(x);
  let out = "";
  for (let i = ID_LEN - 1; i >= 0; i--) out += B32[Number((bits >> BigInt(i * 5)) & 31n)];
  return out;
}

/** Creates a key. The full key is returned here and nowhere else; only HMAC(pepper, secret) is stored. */
export async function createAgentKey(
  db: Db,
  workspaceId: string,
  input: { name: string; projectIds: string[]; allProjects?: boolean; scopes?: ScopeName[] },
  opts: KeyOpts & { createdBy?: string | null },
): Promise<{ key: string; keyId: string }> {
  const keyId = newKeyId();
  const secret = randomBytes(32).toString("base64url");
  await db.insert(agentKeys).values({
    keyId,
    workspaceId,
    name: input.name,
    secretHash: hmac(opts.pepper, secret).toString("hex"),
    // A key for all projects keeps no list: what it reaches is worked out on every request.
    projectIds: input.allProjects ? [] : input.projectIds,
    allProjects: input.allProjects ?? false,
    scopes: input.scopes ?? DEFAULT_SCOPES,
    createdBy: opts.createdBy ?? null,
  });
  return { key: `${PREFIX}${keyId}_${secret}`, keyId };
}

const DUMMY_HASH = Buffer.alloc(32);

/**
 * Checks an `Authorization` header value. Returns the agent actor, or null for anything wrong
 * (malformed, unknown, wrong secret, revoked). The work done is the same on every path so timing
 * does not tell an attacker which part was wrong. Logs nothing.
 */
export async function verifyAgentKey(db: Db, header: string | null | undefined, opts: KeyOpts): Promise<AgentActor | null> {
  const m = /^Bearer ([^\s]+)$/i.exec(header ?? "");
  const parsed = m ? KEY_RE.exec(m[1]!) : null;
  const keyId = parsed?.[1] ?? "-";
  const secret = parsed?.[2] ?? "";
  const [row] = parsed ? await db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId)) : [];
  const given = hmac(opts.pepper, secret);
  const stored = row && /^[0-9a-f]{64}$/.test(row.secretHash) ? Buffer.from(row.secretHash, "hex") : DUMMY_HASH;
  const same = timingSafeEqual(given, stored);
  if (!parsed || !row || !same || row.revokedAt) return null;
  const access = await keyAccess(db, row);
  if (!access) return null;

  const t = (opts.now ?? (() => new Date()))();
  const cutoff = t.getTime() - LAST_USED_EVERY_MS;
  if (!row.lastUsedAt || row.lastUsedAt.getTime() < cutoff) {
    await db
      .update(agentKeys)
      .set({ lastUsedAt: t })
      .where(and(eq(agentKeys.keyId, keyId), or(isNull(agentKeys.lastUsedAt), lt(agentKeys.lastUsedAt, new Date(cutoff)))));
  }
  return { type: "agent", keyId, workspaceId: row.workspaceId, ...access };
}

/**
 * What a key may reach right now: its projects and scopes, recomputed from the creator's CURRENT
 * standing (never frozen at creation). Null when the key is revoked or its creator left the workspace.
 * A key for all projects (allProjects) reaches every project its creator can see right now, so a project made
 * after the key is included and one the creator lost is not.
 * Shared by request auth and by the checks on assigning a task to an agent.
 */
export async function keyAccess(
  db: Db,
  row: Pick<typeof agentKeys.$inferSelect, "workspaceId" | "createdBy" | "projectIds" | "allProjects" | "scopes" | "revokedAt">,
): Promise<{ projectIds: string[]; scopes: ScopeName[] } | null> {
  if (row.revokedAt || !row.createdBy) return null;
  const [mem] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, row.workspaceId), eq(members.userId, row.createdBy)));
  if (!mem) return null;
  const role = mem.role as "owner" | "member" | "viewer";
  const visibleIds = await visibleProjectIds(db, { type: "user", userId: row.createdBy, workspaceId: row.workspaceId, role });
  const visible = new Set(visibleIds);
  const projectIds = row.allProjects ? visibleIds : row.projectIds.filter((id) => visible.has(id));
  const scopes = row.scopes.filter((s): s is ScopeName => Scope.safeParse(s).success);
  return { projectIds, scopes: role === "viewer" ? scopes.filter((x) => x === "tasks:read") : scopes };
}
