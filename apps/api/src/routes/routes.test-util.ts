import { randomBytes } from "node:crypto";
import { cookieOf, makeApp } from "../auth/auth.test-util.js";
import { hashToken, COOKIE } from "../auth/sessions.js";
import { members, projectMembers, sessions, users } from "../db/schema.js";

type Role = "member" | "viewer";
export type Api = Awaited<ReturnType<typeof makeApi>>;
export type Who = "owner" | "member" | "viewer" | "anon";

/** An app with a set-up owner plus a member and a viewer, each with a real session cookie. */
export async function makeApi(opts: Parameters<typeof makeApp>[0] = {}) {
  // Production setup needs the one-time code (Ruling 40); give production apps one and use it.
  const setupToken = opts.setupToken ?? (opts.nodeEnv === "production" ? randomBytes(32).toString("base64url") : undefined);
  const a = await makeApp({ ...opts, setupToken });
  a.clock.t = new Date(); // ops stamp real time; keep the app's clock in step for the Trash window
  const res = await a.setup(setupToken ? { token: setupToken } : {});
  const cookies: Record<string, string> = { owner: cookieOf(res), anon: "" };
  const [m] = await a.h.db.select().from(members);
  const workspaceId = m!.workspaceId;
  const ids: Record<string, string> = { owner: m!.userId };
  const addUser = async (name: Role) => {
    const [u] = await a.h.db.insert(users).values({ name, email: `${name}@example.com` }).returning();
    await a.h.db.insert(members).values({ workspaceId, userId: u!.id, role: name });
    const token = randomBytes(24).toString("base64url");
    await a.h.db.insert(sessions).values({ userId: u!.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 86_400_000) });
    cookies[name] = `${COOKIE}=${token}`;
    ids[name] = u!.id;
  };
  await addUser("member");
  await addUser("viewer");

  const call = async (who: Who, method: string, path: string, body?: unknown, extra: { origin?: string | null } = {}) => {
    const r = await a.req(path, { method, body, cookie: cookies[who] || undefined, origin: extra.origin });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as any) : null, headers: r.headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const get = (who: Who, path: string) => call(who, "GET", path);
  const post = (who: Who, path: string, body?: unknown) => call(who, "POST", path, body ?? {});
  const patch = (who: Who, path: string, body: unknown) => call(who, "PATCH", path, body);
  const del = (who: Who, path: string) => call(who, "DELETE", path);

  const project = async (key: string, extra: Record<string, unknown> = {}, who: Who = "owner") => {
    const r = await post(who, "/v1/projects", { key, name: key, ...extra });
    return r.body.results[0] as { id: string; key: string };
  };
  const task = async (projectId: string, title = "A task", extra: Record<string, unknown> = {}, who: Who = "owner") => {
    const r = await post(who, "/v1/tasks", { projectId, title, ...extra });
    return { ...(r.body.results[0] as { id: string; ref: string }), groupId: r.body.groupId as string };
  };
  const addProjectMember = (projectId: string, who: "member" | "viewer") =>
    a.h.db.insert(projectMembers).values({ projectId, userId: ids[who]! });
  return { ...a, cookies, ids, workspaceId, call, get, post, patch, del, project, task, addProjectMember };
}

/** An agent actor for direct engine calls. */
export function actorFor(api: { workspaceId: string }, projectIds: string[]) {
  return { type: "agent" as const, keyId: "key_test", workspaceId: api.workspaceId, projectIds, scopes: ["tasks:read" as const] };
}
