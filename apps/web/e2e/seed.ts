import { request, type APIRequestContext } from "@playwright/test";

/** Fictional sample data, dated relative to today. */
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const daysFromNow = (n: number) => iso(new Date(Date.now() + n * 864e5));

type Who = "me" | "agent";
interface Seed {
  p: "UNS" | "PRM" | "ME" | "INB";
  title: string;
  status?: string;
  priority: number;
  due: number | null;
  labels: string[];
  who: Who;
  /** Completed by the agent (after the page is open, so the feed carries it). */
  agentDone?: boolean;
}

export const SEED: Seed[] = [
  { p: "UNS", title: "Upload the Android 16 build and new Play listing assets", priority: 3, due: 0, labels: ["launch"], who: "me" },
  { p: "UNS", title: "Update the Linen colours on the onboarding screens", status: "in_progress", priority: 2, due: 0, labels: ["web"], who: "agent" },
  { p: "UNS", title: "Website redesign to the Linen brand", status: "in_progress", priority: 2, due: 1, labels: ["web"], who: "agent" },
  { p: "UNS", title: "Watch the App Store review of build 52", status: "in_progress", priority: 1, due: null, labels: ["release"], who: "agent" },
  { p: "UNS", title: "Get the Courier API key", priority: 2, due: 2, labels: ["payments"], who: "me" },
  { p: "UNS", title: "Get PayGate live keys", priority: 2, due: 3, labels: ["payments"], who: "me" },
  { p: "UNS", title: "Ask the accountant about VAT on EU sales", priority: 1, due: 10, labels: ["tax"], who: "me" },
  { p: "UNS", title: "Write questions for the trademark lawyer call", priority: 3, due: 13, labels: ["legal"], who: "me" },
  { p: "UNS", title: "Linen app icon set", priority: 2, due: 0, labels: ["brand"], who: "agent", agentDone: true },
  { p: "UNS", title: "Play store screenshots for Android 16", priority: 2, due: 0, labels: ["launch"], who: "agent", agentDone: true },
  { p: "PRM", title: "Send beta invite batch 3", priority: 2, due: -1, labels: ["beta"], who: "me" },
  { p: "PRM", title: "Reply to beta feedback emails", priority: 2, due: 0, labels: ["beta"], who: "me" },
  { p: "PRM", title: "Register the OAuth sign-in client", status: "blocked", priority: 3, due: 2, labels: ["auth"], who: "me" },
  { p: "ME", title: "Finish the thesis draft", status: "in_progress", priority: 2, due: 2, labels: ["research"], who: "me" },
  { p: "ME", title: "Book the dentist", priority: 1, due: 7, labels: [], who: "me" },
  { p: "INB", title: "Compare Resend and Postmark for the email sender", priority: 0, due: null, labels: [], who: "me" },
];

export const PROJECTS = [
  { key: "UNS", name: "Unsung", color: "#b45309" },
  { key: "PRM", name: "Prism", color: "#0f766e" },
  { key: "ME", name: "Personal", color: "#be185d" },
];

async function ok<T>(p: Promise<{ ok(): boolean; status(): number; json(): Promise<unknown>; url(): string }>): Promise<T> {
  const r = await p;
  if (!r.ok()) throw new Error(`${r.url()} → ${r.status()} ${JSON.stringify(await r.json().catch(() => null))}`);
  return (await r.json().catch(() => null)) as T;
}

export interface Seeded {
  ids: Record<string, string>;
  refs: Record<string, string>;
  agentKey: string;
  agentKeyId: string;
  /** Bearer-authenticated agent call. */
  agent(method: "patch" | "post", path: string, data: unknown): Promise<unknown>;
}

/**
 * Seeds the prototype's projects and tasks through the API with a signed-in request context.
 * Projects that exist already are reused. The agent ("Claude") gets a key on Unsung.
 */
export async function seedPrototype(req: APIRequestContext, origin: string): Promise<Seeded> {
  const headers = { origin };
  const me = await ok<{ user?: { id: string }; id?: string }>(req.get("/api/v1/auth/me"));
  const meId = (me.user?.id ?? me.id)!;
  const { projects } = await ok<{ projects: { id: string; key: string }[] }>(req.get("/api/v1/projects"));
  const pid: Record<string, string> = Object.fromEntries(projects.map((p) => [p.key, p.id]));
  for (const p of PROJECTS) {
    if (pid[p.key]) continue;
    const r = await ok<{ results: { id: string }[] }>(req.post("/api/v1/projects", { data: p, headers }));
    pid[p.key] = r.results[0]!.id;
  }
  const key = await ok<{ key: string; agent: { keyId: string } }>(req.post("/api/v1/agents", { data: { name: "Claude", projectIds: [pid.UNS] }, headers }));
  const ids: Record<string, string> = {};
  const refs: Record<string, string> = {};
  for (const t of SEED) {
    const r = await ok<{ results: { id: string; ref: string }[] }>(
      req.post("/api/v1/tasks", {
        data: {
          projectId: pid[t.p],
          title: t.title,
          status: t.status ?? "todo",
          priority: t.priority,
          due: t.due === null ? null : daysFromNow(t.due),
          labels: t.labels,
          ...(t.who === "me" ? { assigneeUserId: meId } : { assigneeAgentKeyId: key.agent.keyId }),
        },
        headers,
      }),
    );
    ids[t.title] = r.results[0]!.id;
    refs[t.title] = r.results[0]!.ref;
  }
  // A cookie-less context: a request with both a session cookie and a Bearer key is refused.
  const bare = await request.newContext({ baseURL: origin });
  const agent = (method: "patch" | "post", path: string, data: unknown) =>
    ok<unknown>(bare[method](`/api/v1${path}`, { data, headers: { authorization: `Bearer ${key.key}` } }));
  return { ids, refs, agentKey: key.key, agentKeyId: key.agent.keyId, agent };
}
