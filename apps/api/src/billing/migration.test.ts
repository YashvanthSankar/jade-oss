import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../db/client.js";

/**
 * Billing's migrations as production runs them (Task 27): a server at 0015 with workspaces, then 0016–0018 at deploy.
 * The server admin's own workspaces are exempt; every other one is on Free. And the migrated tables match the schema
 * snapshot (0017 and 0018 are hand-written SQL).
 */
const DRIZZLE = fileURLToPath(new URL("../../drizzle", import.meta.url));
const rows = <T>(r: unknown): T[] => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];

let h: DbHandle;
let upTo15 = "";
beforeAll(async () => {
  // The migrations folder as it was at 0015: the journal cut after idx 15.
  upTo15 = mkdtempSync(path.join(tmpdir(), "jade-mig-"));
  cpSync(DRIZZLE, upTo15, { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(upTo15, "meta/_journal.json"), "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= 15);
  writeFileSync(path.join(upTo15, "meta/_journal.json"), JSON.stringify(journal));
  h = await createDb({ pglite: true });
  await migratePglite(h.db as unknown as PgliteDatabase, { migrationsFolder: upTo15 });
});
afterAll(async () => {
  await h.close();
  rmSync(upTo15, { recursive: true, force: true });
});

describe("billing migrations at deploy", () => {
  it("exempts the admin's workspaces and puts every other workspace on Free", async () => {
    expect(rows<{ t: string | null }>(await h.db.execute(sql`select to_regclass('public.workspace_billing')::text as t`))[0]!.t).toBeNull();
    const A = "00000000-0000-4000-8000-000000000001";
    const B = "00000000-0000-4000-8000-000000000002";
    const W = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
    await h.db.execute(sql`insert into users (id, name, email, is_server_admin) values (${A},'Alex','alex@example.com',true),(${B},'Sam','sam@example.com',false)`);
    await h.db.execute(sql`insert into workspaces (id, name) values (${W(1)},'Alex''s workspace'),(${W(2)},'Orbit'),(${W(3)},'Lumen')`);
    // Lumen: Sam owns it, the admin is only a member there, so it is a customer's workspace.
    await h.db.execute(
      sql`insert into members (workspace_id, user_id, role) values (${W(1)},${A},'owner'),(${W(2)},${B},'owner'),(${W(3)},${B},'owner'),(${W(3)},${A},'member')`,
    );
    await migratePglite(h.db as unknown as PgliteDatabase, { migrationsFolder: DRIZZLE });
    const got = rows<{ name: string; state: string; exempt: boolean; plan: string | null }>(
      await h.db.execute(sql`select w.name, b.state, b.exempt, b.plan from workspaces w join workspace_billing b on b.workspace_id = w.id order by w.name`),
    );
    expect(got).toEqual([
      { name: "Alex's workspace", state: "free", exempt: true, plan: null },
      { name: "Lumen", state: "free", exempt: false, plan: null },
      { name: "Orbit", state: "free", exempt: false, plan: null },
    ]);
  });

  it("the migrated tables match the newest schema snapshot: columns, types, nullability, unique and check constraints", async () => {
    const newest = readdirSync(path.join(DRIZZLE, "meta")).filter((f) => f.endsWith("_snapshot.json")).sort().at(-1)!;
    const snap = JSON.parse(readFileSync(path.join(DRIZZLE, "meta", newest), "utf8")) as {
      tables: Record<string, { columns: Record<string, { type: string; notNull: boolean; default?: unknown }>; uniqueConstraints: Record<string, unknown>; checkConstraints: Record<string, unknown> }>;
    };
    for (const table of ["workspace_billing", "billing_events", "billing_founder_slots"]) {
      const want = snap.tables[`public.${table}`]!;
      const cols = rows<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
        await h.db.execute(sql`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_name = ${table} order by column_name`),
      );
      expect(cols.map((c) => c.column_name).sort(), table).toEqual(Object.keys(want.columns).sort());
      for (const c of cols) {
        expect(c.data_type, `${table}.${c.column_name}`).toBe(want.columns[c.column_name]!.type);
        expect(c.is_nullable === "NO", `${table}.${c.column_name} not null`).toBe(want.columns[c.column_name]!.notNull);
      }
      const cons = rows<{ conname: string; contype: string }>(
        await h.db.execute(sql`select conname, contype from pg_constraint where conrelid = ${table}::regclass and contype in ('u','c')`),
      );
      expect(cons.filter((c) => c.contype === "u").map((c) => c.conname).sort(), table).toEqual(Object.keys(want.uniqueConstraints).sort());
      expect(cons.filter((c) => c.contype === "c").map((c) => c.conname).sort(), table).toEqual(Object.keys(want.checkConstraints).sort());
    }
    const [d] = rows<{ d: string }>(await h.db.execute(sql`select column_default as d from information_schema.columns where table_name = 'workspace_billing' and column_name = 'state'`));
    expect(d!.d).toBe("'free'::text");
  });
});
