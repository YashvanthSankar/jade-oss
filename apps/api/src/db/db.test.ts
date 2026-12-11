import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type Db, type DbHandle } from "./client.js";
import { migrate } from "./migrate.js";
import { agentKeys, projects, tasks, users, workspaces } from "./schema.js";
import { checkCascades, checkTaskNumbering } from "./db.test-util.js";

describe("db (pglite)", () => {
  let h: DbHandle;
  let db: Db;
  beforeAll(async () => {
    h = await createDb({ pglite: true });
    db = h.db;
    await migrate(h);
  });
  afterAll(() => h.close());

  it("numbers tasks per project, race-safe", async () => {
    await checkTaskNumbering(db);
  });

  it("cascades and constraints hold", async () => {
    await checkCascades(db);
  });

  it("migrate is idempotent and rejects unknown drivers", async () => {
    await migrate(h);
    await expect(migrate({ db, driver: "mysql" as never })).rejects.toThrow(/unknown driver/);
  });

  it("enforces unique project key per workspace", async () => {
    const [ws] = await db.insert(workspaces).values({ name: "K" }).returning();
    const v = { workspaceId: ws!.id, key: "DUP", name: "x", color: "#111" };
    await db.insert(projects).values(v);
    await expect(db.insert(projects).values(v)).rejects.toThrow();
  });

  it("rejects invalid status and priority", async () => {
    const [ws] = await db.insert(workspaces).values({ name: "C" }).returning();
    const [p] = await db.insert(projects).values({ workspaceId: ws!.id, key: "CHK", name: "x", color: "#111" }).returning();
    const base = { workspaceId: ws!.id, projectId: p!.id, title: "t" };
    await expect(db.insert(tasks).values({ ...base, number: 1, status: "nope" })).rejects.toThrow();
    await expect(db.insert(tasks).values({ ...base, number: 2, priority: 9 })).rejects.toThrow();
    await db.insert(tasks).values({ ...base, number: 3, labels: ["a"], links: [{ url: "https://x.y", title: "x" }] });
    const [t] = await db.select().from(tasks).where(and(eq(tasks.projectId, p!.id), eq(tasks.number, 3)));
    expect(t?.status).toBe("todo");
    expect(t?.labels).toEqual(["a"]);
  });

  it("stores users and agent keys", async () => {
    const [u] = await db.insert(users).values({ name: "Y", email: "y@x.co" }).returning();
    expect(u?.authProvider).toBe("password");
    const [ws] = await db.insert(workspaces).values({ name: "A" }).returning();
    await db.insert(agentKeys).values({ keyId: "k1", workspaceId: ws!.id, name: "n", secretHash: "h", projectIds: [], scopes: ["tasks:read"] });
  });
});
