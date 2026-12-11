import { afterEach, describe, expect, it } from "vitest";
import { members, workspaces } from "../db/schema.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { startWs, type WsHarness } from "./realtime.test-util.js";

/**
 * The WebSocket follows the session's workspace (Task 26). Access changes reach open sockets at once through the
 * jade_access NOTIFY (the periodic re-check is set to an hour here, so only the NOTIFY can explain a close):
 * removal or a switch closes with 4409 (the client reloads), signing out everywhere with 4401.
 */
let api: Api;
let ws: WsHarness;
afterEach(async () => {
  await ws?.close();
  await api?.h.close().catch(() => {});
});
const slow = { recheckMs: 3_600_000 };

describe("realtime and workspace access", () => {
  it("removing a member closes their socket at once with 4409; then their upgrade is refused (no workspace)", async () => {
    api = await makeApi();
    ws = await startWs(api, slow);
    const c = await ws.connect("member");
    const t0 = Date.now();
    expect((await api.del("owner", `/v1/workspaces/current/members/${api.ids.member}`)).status).toBe(204);
    expect((await c.closed).code).toBe(4409);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await ws.refusal("member")).toBe(403);
  });

  it("switching workspace closes the session's sockets with 4409", async () => {
    api = await makeApi();
    const [other] = await api.h.db.insert(workspaces).values({ name: "Lumen" }).returning();
    await api.h.db.insert(members).values({ workspaceId: other!.id, userId: api.ids.member!, role: "owner" });
    ws = await startWs(api, slow);
    const c = await ws.connect("member");
    expect((await api.post("member", "/v1/auth/workspace", { workspaceId: other!.id })).status).toBe(200);
    expect((await c.closed).code).toBe(4409);
    // A new socket reads the new workspace.
    const again = await ws.connect("member");
    expect(again.ws.readyState).toBe(again.ws.OPEN);
  });

  it("a role change applies without closing; sign out everywhere closes with 4401", async () => {
    api = await makeApi();
    ws = await startWs(api, slow);
    const c = await ws.connect("member");
    expect((await api.patch("owner", `/v1/workspaces/current/members/${api.ids.member}`, { role: "viewer" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(c.ws.readyState).toBe(c.ws.OPEN);
    expect((await api.post("member", "/v1/auth/logout-all")).status).toBe(204);
    expect((await c.closed).code).toBe(4401);
  });

  it("a hello naming another workspace than the session's is closed with 4409", async () => {
    api = await makeApi();
    ws = await startWs(api, slow);
    const c = await ws.open("owner");
    c.send({ type: "hello", since: 0, workspaceId: "00000000-0000-4000-8000-000000000000" });
    expect((await c.closed).code).toBe(4409);
    const ok = await ws.open("owner");
    ok.send({ type: "hello", since: 0, workspaceId: api.workspaceId });
    await ok.waitMessages(1);
  });
});
