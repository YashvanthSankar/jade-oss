import { z } from "zod";
import { masterKeyFrom } from "./ai/crypto.js";
import { createDb } from "./db/client.js";
import { migrateWithLock } from "./db/migrate.js";
import { withLegacyEnv } from "./envCompat.js";
import { startLoop } from "./jobs/loop.js";
import { purgeTrash, TRASH_DAYS } from "./jobs/purgeTrash.js";
import { purgeEmailCodes } from "./auth/codes.js";
import { purgeInviteSends } from "./routes/workspaces.js";
import { sweepConnectRequests } from "./routes/connect.js";
import { expireLeases } from "./ops/runActions.js";
import { pruneNotebook } from "./ops/notebook.js";
import { parseBlockedCidrs, setExtraBlocked } from "./net/outbound.js";
import { type DeliveryLoop, startDeliveryLoop } from "./webhooks/deliver.js";
import { WEBHOOK_CHANNEL } from "./webhooks/outbox.js";
import { billingEnvShape } from "./env.js";
import { billingFor } from "./billing/index.js";
import { billingHour, billingMinute } from "./billing/jobs.js";
import { setPlanDefault } from "./billing/gate.js";

/**
 * The worker process (same image as the API, different command). Three jobs:
 * - every hour, empty the Trash of tasks deleted more than 30 days ago (and delete sign-in codes older than a day and invite send records older than a week);
 * - every minute, end agent runs whose claim lease lapsed (Task 25): the claim is released, the task goes back to
 *   the queue and its timeline says so;
 * - billing (Task 27, hosted only): every minute, a failed payment past its 7-day grace or a cancelled plan at its
 *   period end drops the workspace to Free (never deleting anything); every hour, retry seat updates to Razorpay, re-check subscriptions whose
 *   period ended without a webhook, settle founder places held by old checkouts, and forget old event ids;
 * - deliver outgoing webhooks from the outbox (Ruling 43): woken by NOTIFY when a change writes the outbox,
 *   and polling every second for retries that come due. It needs JADE_MASTER_KEY to open the signing
 *   secrets; without it webhooks stay queued (and the worker says so) while the Trash job still runs.
 * It migrates under the same advisory lock as the API, so whichever starts first migrates and the other
 * waits. SIGTERM stops taking new work, lets a purge and the deliveries in flight finish (each delivery
 * attempt is capped at 10 s), then closes the pool.
 */
const env = z
  .object({
    ...billingEnvShape,
    DATABASE_URL: z.string().min(1),
    JADE_MASTER_KEY: z.string().optional(),
    NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
    /** Same as the api's (env.ts): extra addresses webhooks may never reach. A bad entry stops the worker. */
    OUTBOUND_BLOCKED_CIDRS: z
      .string()
      .default("")
      .refine((v) => parseBlockedCidrs(v) !== null, "OUTBOUND_BLOCKED_CIDRS has an entry that isn't an address or CIDR"),
  })
  .parse(withLegacyEnv(process.env));
setExtraBlocked(parseBlockedCidrs(env.OUTBOUND_BLOCKED_CIDRS) ?? []);
const intervalMs = Number(process.env.WORKER_INTERVAL_MS ?? 3600_000);
const leaseSweepMs = Number(process.env.LEASE_SWEEP_MS ?? 60_000);
const pollMs = Number(process.env.WEBHOOK_POLL_MS ?? 1000);

await migrateWithLock(env.DATABASE_URL, { log: (m) => console.log(m) });
const handle = await createDb(env.DATABASE_URL);
console.log(`worker: started; Trash purge (older than ${TRASH_DAYS} days) every ${intervalMs >= 60_000 ? `${Math.round(intervalMs / 60_000)} min` : `${intervalMs} ms`}`);

/** Only the error's name and code: database errors can carry row data. */
const errLine = (what: string) => (err: unknown) => {
  const e = err as { name?: string; code?: unknown };
  console.error(`worker: ${what} failed name=${e.name ?? "-"} code=${typeof e.code === "string" ? e.code : "-"}`);
};

const loop = startLoop({
  intervalMs,
  run: async () => {
    const n = await purgeTrash(handle.db);
    if (n > 0) console.log(`worker: purged ${n} task(s) from the Trash`);
    // Sign-in codes older than a day (Task 26): the hourly send limit no longer needs them.
    const codes = await purgeEmailCodes(handle.db, new Date());
    if (codes > 0) console.log(`worker: deleted ${codes} old sign-in code(s)`);
    // Invite send records older than a week (the invite caps look back a day).
    const sends = await purgeInviteSends(handle.db, new Date());
    if (sends > 0) console.log(`worker: deleted ${sends} old invite send record(s)`);
    // The Notebook's retention: presence after a day, agent events after 30 days, brief records after 180.
    const nb = await pruneNotebook(handle.db, new Date());
    if (nb > 0) console.log(`worker: deleted ${nb} old notebook event(s) and brief record(s)`);
    // Billing's hourly upkeep (Task 27): seat updates, missed webhooks, held founder places, old event ids.
    const b = await billingHour(handle.db, billing, new Date());
    if (b.seats + b.refreshed + b.slotsReleased > 0) console.log(`worker: billing seats=${b.seats} refreshed=${b.refreshed} founder_places_released=${b.slotsReleased}`);
  },
  onError: errLine("purge"),
});

const billing = billingFor(env);
// The billing gate fails closed (its own housekeeping passes system: true and never reaches it).
setPlanDefault({ enforce: billing.config.configured });

const leases = startLoop({
  intervalMs: leaseSweepMs,
  run: async () => {
    const n = await expireLeases(handle.db, new Date());
    if (n > 0) console.log(`worker: ${n} claim(s) expired and went back to the queue`);
    // `jadectl connect` requests past their time (Task 35): keys never collected are revoked.
    const c = await sweepConnectRequests(handle.db, new Date());
    if (c > 0) console.log(`worker: ${c} connect request(s) expired`);
  },
  onError: errLine("lease expiry"),
});

// Billing's clock (Task 27): no Razorpay calls, so it runs as often as the lease sweep.
const billingSweep = startLoop({
  intervalMs: Number(process.env.BILLING_SWEEP_MS ?? leaseSweepMs),
  run: async () => {
    const n = await billingMinute(handle.db, billing, new Date());
    if (n > 0) console.log(`worker: ${n} workspace(s) back on Free (plan ended, or payment failed past grace)`);
  },
  onError: errLine("billing sweep"),
});

let deliveries: DeliveryLoop | null = null;
let unlisten: (() => Promise<void>) | null = null;
let masterKey: Buffer | null = null;
try {
  masterKey = env.JADE_MASTER_KEY ? masterKeyFrom(env.JADE_MASTER_KEY) : null;
} catch {
  masterKey = null;
}
if (masterKey) {
  deliveries = startDeliveryLoop(
    { db: handle.db, masterKey, nodeEnv: env.NODE_ENV, log: (line) => console.log(line) },
    { pollMs, onError: errLine("webhook delivery") },
  );
  // Each (re)listen also catches up: notifications sent while the listen connection was down are lost.
  unlisten = await handle.listen(WEBHOOK_CHANNEL, () => deliveries?.wake(), () => deliveries?.wake()).catch(() => null);
  console.log("worker: delivering webhooks");
} else {
  console.error("worker: JADE_MASTER_KEY is missing or invalid; webhooks stay queued until it is set");
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log("worker: shutting down");
  await unlisten?.().catch(() => {});
  await Promise.all([loop.stop(), leases.stop(), billingSweep.stop(), deliveries?.stop()]);
  await handle.close().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
