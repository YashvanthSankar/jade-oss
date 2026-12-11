import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserActor } from "../auth/middleware.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { type ChangesMessage, Hub, type HubConn } from "./hub.js";

let api: Api;
let hub: Hub;
beforeEach(async () => {
  api = await makeApi();
});
afterEach(async () => {
  await hub?.stop();
  await api.h.close().catch(() => {});
});

const owner = (): UserActor => ({ type: "user", userId: api.ids.owner!, workspaceId: api.workspaceId, role: "owner" });
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

/** A conn whose send succeeds `ok` times, then reports the socket can't take more. */
function conn(ok: number) {
  const sent: ChangesMessage[] = [];
  let failed = 0;
  const c: HubConn = {
    actor: owner(),
    send(msg) {
      if (sent.length >= ok) {
        failed++;
        return false;
      }
      sent.push(msg);
      return true;
    },
    fail() {},
  };
  return { c, sent, failed: () => failed };
}

describe("Hub", () => {
  it("stops pumping a client once send fails, and drops it", async () => {
    hub = new Hub({ db: api.h.db, listen: api.h.listen, pageSize: 1 });
    await hub.start();
    const p = await api.project("UNS");
    const since = (await api.get("owner", "/v1/bootstrap")).body.lastActivityId as number;
    for (const t of ["a", "b", "c", "d"]) await api.task(p.id, t);
    const x = conn(2); // takes 2 pages, then its buffer is "full"
    hub.join(x.c, since);
    await tick();
    expect(x.sent.map((m) => m.changes[0]!.entity && (m.changes[0]!.entity as { title: string }).title)).toEqual(["a", "b"]);
    expect(x.failed()).toBe(1); // the 3rd page was refused, and no 4th was read or offered
    expect(hub.size).toBe(0);
    // Later changes don't reach it either.
    await api.task(p.id, "e");
    await tick();
    expect(x.failed()).toBe(1);
  });

  it("leave() uses the workspace captured at join, even after the actor is swapped", async () => {
    hub = new Hub({ db: api.h.db, listen: api.h.listen });
    await hub.start();
    const x = conn(100);
    hub.join(x.c, (await api.get("owner", "/v1/bootstrap")).body.lastActivityId);
    await tick();
    expect(hub.size).toBe(1);
    expect(x.sent).toHaveLength(1); // the hello answer
    x.c.actor = { ...owner(), workspaceId: crypto.randomUUID() }; // a re-check hands back a different actor object
    hub.leave(x.c);
    expect(hub.size).toBe(0);
    const p = await api.project("UNS");
    await api.task(p.id, "after leave");
    await tick();
    expect(x.sent).toHaveLength(1);
  });
});
