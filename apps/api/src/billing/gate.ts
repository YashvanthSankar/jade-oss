import { AsyncLocalStorage } from "node:async_hooks";
import type { Actor } from "@jade/core";
import { and, asc, count, eq, isNull, ne } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agentKeys, members, projects, workspaceBilling } from "../db/schema.js";
import { OpsError } from "../ops/errors.js";
import { FREE_LIMITS, INBOX_KEY } from "./config.js";

/**
 * THE billing gate (Task 27): "may this actor make this write under this workspace's plan?" One module, used by the ops
 * engine (tasks, projects, memory, notes), undo, every run action, webhook settings, agent keys, invites and the MCP
 * layer before a write tool.
 *
 * - Free (every new hosted workspace's plan) is for one person: only the workspace's billing owner writes (the owner
 *   who started the paid plan, or else the earliest owner). Anyone else, other owners too (left from a paid plan that
 *   ended, or an agent key one of them made), is read-only: 402 `payment_required` until the workspace upgrades or
 *   comes back to one person. Promoting someone on Free is refused, so it can't buy back writes. Reads always work;
 *   nothing is ever deleted.
 * - Free's limits are checked when something is created, never by taking anything away: a 4th active project, a 3rd
 *   active agent key, or inviting anyone (on Free, and on Pro: one person) answer 402 `plan_limit` naming the limit.
 * - Paid (active, or past due within its 7-day grace) and exempt workspaces have no limits.
 *
 * It applies only on a hosted server whose billing is set up (otherwise nobody could upgrade): each API request runs
 * inside `planContext` saying so (app.ts). It fails closed: outside a request, the process default applies (set at
 * start by the API and the worker); with neither, it throws, so a new write path can't skip billing by accident. The
 * worker's own housekeeping opts out with `system: true` and never reaches the gate.
 */

export interface PlanContext {
  /** Hosted with Razorpay set up. */
  enforce: boolean;
}
export const planContext = new AsyncLocalStorage<PlanContext>();
let processDefault: PlanContext | null = null;
/** The API and the worker set this at start (billing set up or not); tests set it in their setup file. */
export function setPlanDefault(ctx: PlanContext | null): void {
  processDefault = ctx;
}
function enforcing(): boolean {
  const ctx = planContext.getStore() ?? processDefault;
  if (!ctx) throw new Error("billing gate: no plan context (run inside planContext, set the process default, or pass system: true)");
  return ctx.enforce;
}

export type Limit = "projects" | "keys" | "invite_free" | "invite_pro" | "promote_free" | "seats_unsynced";
export const LIMIT_TEXT: Record<Limit, string> = {
  projects: `Free includes ${FREE_LIMITS.projects} projects. Archive one or upgrade to Pro.`,
  keys: `Free includes ${FREE_LIMITS.keys} agent keys. Revoke one or upgrade to Pro.`,
  invite_free: "Free is for one person. Upgrade to Team to invite people.",
  invite_pro: "Pro is for one person. Switch to Team to invite people.",
  promote_free: "Free is for one person, so nobody else can be given access. Upgrade to Team first.",
  seats_unsynced: "Razorpay hasn't accepted the last seat change yet, so nobody new can join for now. See Settings → Billing.",
};

/** The plan-limit refusal (402 plan_limit). */
export const planLimit = (limit: Limit) => new OpsError("payment_required", LIMIT_TEXT[limit], { kind: "plan_limit", limit });
/** The read-only refusal for anyone but an owner on Free (402 payment_required). */
const readOnly = () => new OpsError("payment_required", "this workspace is on Free, where only one person can make changes", { kind: "read_only" });

/** What a person or an agent is told when they are read-only; `origin` is the web app's (WEB_ORIGIN). */
export const paymentRequiredText = (origin: string) =>
  `This Jade workspace is on the Free plan, where only one person can make changes, so this change wasn't saved. Ask its owner to upgrade at ${origin.replace(/\/$/, "")}/settings/billing.`;
export const billingUrl = (origin: string) => `${origin.replace(/\/$/, "")}/settings/billing`;

type Q = Pick<Db, "select">;

type Row = { state: string; exempt: boolean; plan: string | null; billingOwnerId: string | null; seatSyncError: string | null };
async function rowOf(tx: Q, workspaceId: string): Promise<Row | null> {
  if (!enforcing()) return null;
  const [b] = await tx
    .select({ state: workspaceBilling.state, exempt: workspaceBilling.exempt, plan: workspaceBilling.plan, billingOwnerId: workspaceBilling.billingOwnerId, seatSyncError: workspaceBilling.seatSyncError })
    .from(workspaceBilling)
    .where(eq(workspaceBilling.workspaceId, workspaceId));
  return b ?? null;
}
const planOfRow = (b: Row | null): "free" | "pro" | "team" | "exempt" | null => (!b ? null : b.exempt ? "exempt" : b.state === "free" ? "free" : b.plan === "pro" ? "pro" : "team");

/** The workspace's plan as the gate sees it: "free" (limits apply), "pro", "team" or "exempt", or null when nothing is enforced. */
export async function planOf(tx: Q, workspaceId: string): Promise<"free" | "pro" | "team" | "exempt" | null> {
  return planOfRow(await rowOf(tx, workspaceId));
}

/** On Free, the one person who writes: the billing owner while still an owner, else the earliest owner. */
export async function freeWriter(tx: Q, workspaceId: string, billingOwnerId: string | null): Promise<string | null> {
  const owners = await tx
    .select({ userId: members.userId })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.role, "owner")))
    .orderBy(asc(members.createdAt), asc(members.userId));
  if (billingOwnerId && owners.some((o) => o.userId === billingOwnerId)) return billingOwnerId;
  return owners[0]?.userId ?? null;
}

/** The person an actor writes as: people and Ask Jade themselves; an agent key its creator. */
async function personOf(tx: Q, actor: Actor): Promise<string | null> {
  if (actor.type !== "agent") return actor.userId;
  const [k] = await tx.select({ by: agentKeys.createdBy }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
  return k?.by ?? null;
}

/**
 * The gate for a write to the workspace's data. Call it inside the write's transaction, after the workspace lock.
 * `newProjects` is how many projects the write creates (Free's limit counts active ones, not the built-in Inbox).
 */
export async function assertWritable(tx: Q, actor: Actor, intent: { newProjects?: number } = {}): Promise<void> {
  const b = await rowOf(tx, actor.workspaceId);
  if (planOfRow(b) !== "free") return;
  const writer = await freeWriter(tx, actor.workspaceId, b!.billingOwnerId);
  if (!writer || (await personOf(tx, actor)) !== writer) throw readOnly();
  if (intent.newProjects) {
    const [r] = await tx.select({ n: count() }).from(projects).where(and(eq(projects.workspaceId, actor.workspaceId), isNull(projects.archivedAt), ne(projects.key, INBOX_KEY)));
    if (Number(r?.n ?? 0) + intent.newProjects > FREE_LIMITS.projects) throw planLimit("projects");
  }
}

/** Free's agent-key limit: refuses a 3rd active key. */
export async function assertKeyAllowed(tx: Q, workspaceId: string): Promise<void> {
  if ((await planOf(tx, workspaceId)) !== "free") return;
  const [r] = await tx.select({ n: count() }).from(agentKeys).where(and(eq(agentKeys.workspaceId, workspaceId), isNull(agentKeys.revokedAt)));
  if (Number(r?.n ?? 0) >= FREE_LIMITS.keys) throw planLimit("keys");
}

/**
 * Free and Pro are for one person: inviting anyone (and accepting an invite) needs Team. On Team, nobody new joins
 * while Razorpay refuses the last seat change (it would be a seat nobody pays for).
 */
export async function assertInviteAllowed(tx: Q, workspaceId: string): Promise<void> {
  const b = await rowOf(tx, workspaceId);
  const plan = planOfRow(b);
  if (plan === "free") throw planLimit("invite_free");
  if (plan === "pro") throw planLimit("invite_pro");
  if (plan === "team" && b!.seatSyncError) throw planLimit("seats_unsynced");
}

const RANK: Record<string, number> = { viewer: 0, member: 1, owner: 2 };
/**
 * A role change that gives someone more access: refused on Free (one writer). On Team, a viewer becoming a member or
 * owner is a new paid seat, refused while Razorpay refuses the last seat change.
 */
export async function assertRoleChangeAllowed(tx: Q, workspaceId: string, from: string, to: string): Promise<void> {
  if ((RANK[to] ?? 0) <= (RANK[from] ?? 0)) return;
  const b = await rowOf(tx, workspaceId);
  const plan = planOfRow(b);
  if (plan === "free") throw planLimit("promote_free");
  if (plan === "team" && b!.seatSyncError && from === "viewer") throw planLimit("seats_unsynced");
}

/** Free keeps 7 days of run history in view: runs that ended before this are hidden (never deleted). Null = all. */
export async function historyCutoff(tx: Q, workspaceId: string, now: Date): Promise<Date | null> {
  return (await planOf(tx, workspaceId)) === "free" ? new Date(now.getTime() - FREE_LIMITS.historyDays * 24 * 3_600_000) : null;
}
