import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import postgres from "postgres";
import * as schema from "./schema.js";

/** The one database type later code uses; both drivers satisfy it. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
/** A transaction handle, or the db itself. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type Driver = "pglite" | "postgres";
/**
 * LISTEN on a channel. `onListen` runs each time the listen is (re)established: postgres-js keeps one
 * dedicated LISTEN connection and re-listens after it drops, and notifications sent while it was down are
 * lost, so callers catch up in `onListen`. Resolves to an unlisten function.
 */
export type ListenFn = (channel: string, onNotify: (payload: string) => void, onListen?: () => void) => Promise<() => Promise<void>>;
export interface DbHandle {
  db: Db;
  driver: Driver;
  close: () => Promise<void>;
  listen: ListenFn;
}

export async function createDb(target: string | { pglite: true }): Promise<DbHandle> {
  if (typeof target === "string") {
    const client = postgres(target, { max: 10, onnotice: () => {} });
    const listen: ListenFn = async (channel, onNotify, onListen) => (await client.listen(channel, onNotify, onListen)).unlisten;
    return { db: drizzlePostgres(client, { schema }), close: () => client.end(), driver: "postgres", listen };
  }
  // pg_trgm: near-duplicate memory entries (Task 24), as on the real server.
  const client = new PGlite({ extensions: { pg_trgm } });
  await client.waitReady;
  const listen: ListenFn = async (channel, onNotify, onListen) => {
    const unlisten = await client.listen(channel, onNotify);
    onListen?.();
    return () => unlisten();
  };
  return { db: drizzlePglite(client, { schema }), close: () => client.close(), driver: "pglite", listen };
}

/** Race-safe per-project task number; call inside the transaction that inserts the task. */
export async function nextTaskNumber(tx: Pick<Db, "execute">, projectId: string): Promise<number> {
  const res = await tx.execute(
    sql`UPDATE projects SET next_task_number = next_task_number + 1 WHERE id = ${projectId} RETURNING next_task_number - 1 AS n`,
  );
  const rows = (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows) as { n: number }[];
  const n = rows[0]?.n;
  if (n === undefined) throw new Error(`project not found: ${projectId}`);
  return Number(n);
}
