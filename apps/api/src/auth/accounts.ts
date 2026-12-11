import { randomUUID } from "node:crypto";
import { and, asc, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, invites, members, projects, userIdentities, users, workspaces } from "../db/schema.js";
import { secretHash } from "./secrets.js";
import { createBilling } from "../billing/store.js";
import { assertInviteAllowed } from "../billing/gate.js";

/**
 * Accounts and workspaces (Task 26): what a proven email address (an email code, or Google with email_verified)
 * leads to. One rule for linking: an account is only ever reached through an address someone has just proven, or
 * through the Google identity (provider, sub) already linked to it. Never through an unproven address.
 */

export type Role = "owner" | "member" | "viewer";
export type InviteRow = typeof invites.$inferSelect;

/** How long an invite link works. */
export const INVITE_DAYS = 7;
export const INVITE_MS = INVITE_DAYS * 24 * 3600 * 1000;

/** Hosted mode: at most this many new workspaces per client address per day (sign-ups and "Create a workspace"). */
export const WORKSPACES_PER_IP_PER_DAY = 10;

export const normalEmail = (e: string) => e.trim().toLowerCase();

/** "Sam Lee" → "Sam"; "" → "". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/** The name a new account starts with when nothing better is known: the part of the address before the @. */
export const nameFromEmail = (email: string) => (email.split("@")[0] ?? "").slice(0, 100) || "You";

/** "<First name>'s workspace", capped to the workspace name limit. */
export const defaultWorkspaceName = (name: string) => `${firstName(name).slice(0, 180) || "My"}'s workspace`;

/**
 * Serialises everything that may create or link the account for one address (two sign-ins at once, a code and a
 * Google callback racing) for the rest of the transaction.
 */
export async function lockEmail(tx: Pick<Db, "execute">, email: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`account:${email}`}))`);
}

/**
 * A new workspace with its owner and an empty Inbox project (as first-run setup makes; no demo data), and its billing
 * row (Task 27): on Free, or exempt when the server admin makes it.
 */
export async function createWorkspaceFor(tx: Db, userId: string, name: string, now: Date) {
  // Database time for created_at, as first-run setup uses: the oldest workspace is the server owner's (waitlist).
  const [ws] = await tx.insert(workspaces).values({ name }).returning();
  const [u] = await tx.select({ admin: users.isServerAdmin }).from(users).where(eq(users.id, userId));
  await createBilling(tx, ws!.id, { exempt: u?.admin === true, now });
  await tx.insert(members).values({ workspaceId: ws!.id, userId, role: "owner" });
  await tx.insert(projects).values({ workspaceId: ws!.id, key: "INB", name: "Inbox", color: "#8a8984" });
  await logMember(tx, ws!.id, userId, "create", null, { userId, role: "owner", via: "created" }, now);
  return ws!;
}

/**
 * A membership change in the workspace's activity log (entity "member" or "invite"): account admin, not task data,
 * so it is never undoable and never on the change feed. Never a token.
 */
export async function logMember(
  tx: Pick<Db, "insert">,
  workspaceId: string,
  actorUserId: string | null,
  action: "create" | "update" | "delete",
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  now: Date,
  entity: { type: "member" | "invite"; id: string } = { type: "member", id: String((after ?? before)?.userId ?? "") },
): Promise<void> {
  await tx.insert(activity).values({
    workspaceId,
    groupId: randomUUID(),
    actorType: "user",
    actorId: actorUserId,
    entityType: entity.type,
    entityId: entity.id,
    action,
    before,
    after,
    createdAt: now,
  });
}

export type InviteState = "open" | "expired" | "revoked" | "used";
export const inviteState = (i: Pick<InviteRow, "acceptedAt" | "revokedAt" | "expiresAt">, now: Date): InviteState =>
  i.acceptedAt ? "used" : i.revokedAt ? "revoked" : i.expiresAt <= now ? "expired" : "open";

/** The invite a link's token belongs to, or null (malformed or unknown). Looked up by its HMAC. */
export async function inviteByToken(db: Db, pepper: string, token: string): Promise<InviteRow | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [row] = await db.select().from(invites).where(eq(invites.tokenHash, secretHash(pepper, "invite", token)));
  return row ?? null;
}

/**
 * Uses an open invite for this person: marks it accepted (only if it is still open: single use, even under a race)
 * and adds the membership. Someone already in the workspace keeps their role. False when the invite was no longer
 * open.
 */
export async function acceptInvite(tx: Db, invite: InviteRow, userId: string, now: Date): Promise<boolean> {
  // Free and Pro are for one person (Task 27): an invite can't be used there (the invite route says why).
  try {
    await assertInviteAllowed(tx, invite.workspaceId);
  } catch {
    return false;
  }
  const [won] = await tx
    .update(invites)
    .set({ acceptedAt: now, acceptedBy: userId })
    .where(and(eq(invites.id, invite.id), isNull(invites.acceptedAt), isNull(invites.revokedAt), gt(invites.expiresAt, now)))
    .returning({ id: invites.id });
  if (!won) return false;
  const added = await tx
    .insert(members)
    .values({ workspaceId: invite.workspaceId, userId, role: invite.role })
    .onConflictDoNothing()
    .returning({ userId: members.userId });
  if (added.length) await logMember(tx, invite.workspaceId, userId, "create", null, { userId, role: invite.role, via: "invite" }, now);
  return true;
}

/** What a proven address (or Google identity) leads to. */
export type Proof = { kind: "email"; email: string } | { kind: "google"; email: string; sub: string; name?: string; givenName?: string };

export type SignInOutcome =
  | {
      ok: true;
      userId: string;
      /** A new account and workspace were made (hosted sign-up): the web app shows onboarding. */
      created: boolean;
      /** The workspace the session should start in (a new one, or the one an invite just joined), else null. */
      workspaceId: string | null;
      /** What happened to the invite that came with the sign-in, if one did. */
      invite: "accepted" | "invalid" | "wrong_email" | null;
    }
  | { ok: false; error: "no_account" | "setup_needed" | "signup_limit" | "invite_invalid" };

/** The invite a new account was being made for was used or revoked a moment ago: nothing is kept. */
class InviteRace extends Error {}

export interface SignInOptions {
  hosted: boolean;
  pepper: string;
  now: Date;
  /** The invite link's token, when the sign-in started on /invite/<token>. */
  inviteToken?: string | null;
  /** Reserves one new workspace for this client address (hosted sign-up); false when over the daily cap. */
  reserveWorkspace: () => boolean;
  /** Gives the reservation back (the sign-up didn't happen after all). */
  releaseWorkspace: () => void;
}

/**
 * Signs in (or up) a person who just proved `proof`, in one transaction under the address's lock:
 * - Google: the linked identity's account; else the account with that address, which gets the identity linked;
 * - email code: the account with that address;
 * - an open invite for this same address is accepted (and is how a new account is made on a self-hosted server);
 * - no account: hosted mode makes one (name from Google, else the address before the @) with a workspace of its own;
 *   self-host answers no_account.
 * The address is marked proven (users.email_verified_at) whenever the proof is for the account's own address.
 */
export async function completeSignIn(db: Db, proof: Proof, o: SignInOptions): Promise<SignInOutcome> {
  const email = normalEmail(proof.email);
  const invite = o.inviteToken ? await inviteByToken(db, o.pepper, o.inviteToken) : null;
  const inviteOk = invite !== null && inviteState(invite, o.now) === "open";
  let reserved = false;
  try {
    return await db.transaction(async (tx) => {
      await lockEmail(tx, email);
      let user: { id: string; email: string | null; emailVerifiedAt: Date | null } | undefined;
      if (proof.kind === "google") {
        const [linked] = await tx
          .select({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt })
          .from(userIdentities)
          .innerJoin(users, eq(users.id, userIdentities.userId))
          .where(and(eq(userIdentities.provider, "google"), eq(userIdentities.subject, proof.sub)));
        user = linked;
      }
      if (!user) {
        const [byEmail] = await tx.select({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.email, email));
        user = byEmail;
      }

      let created = false;
      let newViaInvite = false;
      let workspaceId: string | null = null;
      let inviteResult: "accepted" | "invalid" | "wrong_email" | null = o.inviteToken ? (inviteOk ? null : "invalid") : null;
      const inviteForMe = inviteOk && invite!.email === email;
      if (inviteOk && !inviteForMe) inviteResult = "wrong_email";

      if (!user) {
        if (!inviteForMe) {
          if (!o.hosted) return { ok: false as const, error: "no_account" as const };
          // A hosted server takes sign-ups once its owner has set it up (so the instance owner is the founder).
          const [ws] = await tx.select({ n: count() }).from(workspaces);
          if ((ws?.n ?? 0) === 0) return { ok: false as const, error: "setup_needed" as const };
          if (!o.reserveWorkspace()) return { ok: false as const, error: "signup_limit" as const };
          reserved = true;
        }
        const name = (proof.kind === "google" && proof.name?.trim()) || nameFromEmail(email);
        const [u] = await tx.insert(users).values({ name: name.slice(0, 200), email, authProvider: proof.kind, emailVerifiedAt: o.now }).returning();
        user = { id: u!.id, email, emailVerifiedAt: o.now };
        newViaInvite = inviteForMe;
        if (!inviteForMe) {
          const first = (proof.kind === "google" && proof.givenName?.trim()) || name;
          workspaceId = (await createWorkspaceFor(tx, u!.id, defaultWorkspaceName(first), o.now)).id;
          created = true;
        }
      } else if (user.email === email && !user.emailVerifiedAt) {
        await tx.update(users).set({ emailVerifiedAt: o.now }).where(eq(users.id, user.id));
      }

      if (proof.kind === "google") {
        await tx
          .insert(userIdentities)
          .values({ userId: user.id, provider: "google", subject: proof.sub, email, createdAt: o.now, lastUsedAt: o.now })
          .onConflictDoUpdate({ target: [userIdentities.provider, userIdentities.subject], set: { email, lastUsedAt: o.now } });
      }

      // The invite is for the address just proven, and that address is this account's own.
      if (inviteForMe && user.email === email) {
        if (await acceptInvite(tx, invite!, user.id, o.now)) {
          inviteResult = "accepted";
          workspaceId = invite!.workspaceId;
        } else if (newViaInvite) throw new InviteRace();
        else inviteResult = "invalid";
      } else if (inviteForMe) inviteResult = "wrong_email";

      return { ok: true as const, userId: user.id, created, workspaceId, invite: inviteResult };
    });
  } catch (err) {
    if (reserved) o.releaseWorkspace();
    if (err instanceof InviteRace) return { ok: false, error: "invite_invalid" };
    throw err;
  }
}

/** Every workspace this person belongs to, oldest membership first. */
export async function workspacesOf(db: Db, userId: string) {
  return db
    .select({ id: workspaces.id, name: workspaces.name, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(eq(members.userId, userId))
    .orderBy(asc(members.createdAt), asc(members.workspaceId));
}
