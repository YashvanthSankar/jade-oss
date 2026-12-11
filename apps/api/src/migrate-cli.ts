import { migrateWithLock } from "./db/migrate.js";

/**
 * `node dist/migrate-cli.js`: applies pending migrations under the advisory lock and exits. infra/server-deploy.sh
 * runs it in a one-off api container before swapping the running containers, so a failing migration stops the
 * deploy with a clear message instead of an api that never turns healthy. Needs only DATABASE_URL.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("migrate: DATABASE_URL is not set");
  process.exit(1);
}
try {
  await migrateWithLock(url, { log: (m) => console.log(m) });
  console.log("migrate: database is up to date");
} catch (err) {
  // Only the error's name and code: the message can carry connection details.
  const e = err as { name?: string; code?: unknown; message?: string };
  // Our own lock-timeout message is safe to show; anything else only by name and code.
  if (e.message?.startsWith("migrate: ")) console.error(e.message);
  else console.error(`migrate: failed name=${e.name ?? "-"} code=${typeof e.code === "string" ? e.code : "-"}`);
  process.exit(1);
}
