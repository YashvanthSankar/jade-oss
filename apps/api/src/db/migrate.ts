import { fileURLToPath } from "node:url";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { DbHandle } from "./client.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Applies the committed SQL migrations using the handle's explicit driver. Idempotent. */
export async function migrate({ db, driver }: Pick<DbHandle, "db" | "driver">): Promise<void> {
  switch (driver) {
    case "pglite":
      return migratePglite(db as unknown as PgliteDatabase, { migrationsFolder });
    case "postgres":
      return migratePostgres(db as unknown as PostgresJsDatabase, { migrationsFolder });
    default:
      throw new Error(`migrate: unknown driver ${String(driver)}`);
  }
}

/** Session-level advisory lock key for migrations ("STEW" in ASCII). Any process that migrates takes it first. */
export const MIGRATE_LOCK_KEY = 0x53544557;

/**
 * Migrates real Postgres while holding an advisory lock, so the api and the worker (or two api replicas)
 * starting at once never run the same migration twice: the second waits, then finds nothing to do.
 * A session lock must stay on one connection, so this opens its own single-connection client (max: 1),
 * separate from the app's pool, and closes it afterwards; the lock is released with the session even if
 * the process dies mid-migration. It never waits forever: it polls pg_try_advisory_lock and gives up with a
 * clear error after `timeoutMs` (default 60 s), so a stuck holder fails a deploy instead of hanging it.
 */
export async function migrateWithLock(
  url: string,
  opts: { log?: (msg: string) => void; timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const pollMs = opts.pollMs ?? 500;
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const deadline = Date.now() + timeoutMs;
    let logged = false;
    for (;;) {
      const [got] = await client<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(${MIGRATE_LOCK_KEY}) AS ok`;
      if (got?.ok) break;
      if (Date.now() >= deadline) {
        throw new Error(`migrate: another process held the migration lock for ${timeoutMs / 1000} s; giving up (is a stuck migration running?)`);
      }
      if (!logged) opts.log?.("migrate: another process is migrating; waiting for it");
      logged = true;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    try {
      await migratePostgres(drizzle(client), { migrationsFolder });
    } finally {
      await client`SELECT pg_advisory_unlock(${MIGRATE_LOCK_KEY})`.catch(() => {});
    }
  } finally {
    await client.end({ timeout: 5 });
  }
}
