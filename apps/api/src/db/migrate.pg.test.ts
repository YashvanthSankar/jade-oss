import { afterAll, beforeAll, expect, it } from "vitest";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { MIGRATE_LOCK_KEY, migrateWithLock } from "./migrate.js";

/** A throwaway database next to the test one, so the migrations really run from empty. */
function urlFor(db: string) {
  const u = new URL(TEST_DATABASE_URL!);
  u.pathname = `/${db}`;
  return u.toString();
}

describePg("migrateWithLock (real postgres)", () => {
  const name = `jade_migrate_lock_${Math.random().toString(36).slice(2, 8)}`;
  let admin: postgres.Sql;
  beforeAll(async () => {
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE ${name}`);
  });
  afterAll(async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("two processes migrating an empty database at once both succeed, and the schema is applied once", async () => {
    const url = urlFor(name);
    await Promise.all([migrateWithLock(url), migrateWithLock(url), migrateWithLock(url)]);
    const c = postgres(url, { max: 1 });
    const [r] = await c<{ n: number }[]>`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    const [t] = await c<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'tasks'`;
    // Nothing left holding the lock.
    const [l] = await c<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = ${MIGRATE_LOCK_KEY}`;
    await c.end();
    expect(r!.n).toBeGreaterThan(0);
    expect(t!.n).toBe(1);
    expect(l!.n).toBe(0);
  });

  it("waits while another session holds the lock, then runs", async () => {
    const url = urlFor(name);
    const holder = postgres(url, { max: 1 });
    await holder`SELECT pg_advisory_lock(${MIGRATE_LOCK_KEY})`;
    const logs: string[] = [];
    let done = false;
    const run = migrateWithLock(url, { log: (m) => logs.push(m) }).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    expect(logs.join()).toMatch(/waiting/);
    await holder`SELECT pg_advisory_unlock(${MIGRATE_LOCK_KEY})`;
    await run;
    expect(done).toBe(true);
    await holder.end();
  });

  it("gives up with a clear error instead of hanging when the lock is never released", async () => {
    const url = urlFor(name);
    const holder = postgres(url, { max: 1 });
    await holder`SELECT pg_advisory_lock(${MIGRATE_LOCK_KEY})`;
    try {
      const t0 = Date.now();
      await expect(migrateWithLock(url, { timeoutMs: 800, pollMs: 100 })).rejects.toThrow(/migration lock.*0\.8 s/);
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      await holder.end();
    }
    // Released with the holder's session: the next run goes through.
    await migrateWithLock(url, { timeoutMs: 5000 });
  });
});
