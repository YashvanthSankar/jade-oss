import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { createDb } from "./db/client.js";
import { migrateWithLock } from "./db/migrate.js";
import { shutdownApi } from "./lifecycle.js";
import { parseEnv } from "./env.js";
import { parseBlockedCidrs, setExtraBlocked } from "./net/outbound.js";
import { devMockEnabled } from "./ai/providers.js";
import { createRealtime } from "./routes/ws.js";
import { billingFor } from "./billing/index.js";
import { billingWarning } from "./billing/config.js";
import { setPlanDefault } from "./billing/gate.js";

/**
 * The API process: Postgres from DATABASE_URL, migrations on start (under an advisory lock, so the worker
 * or a second api starting at the same moment waits instead of racing), then Hono on PORT (default 3001).
 * `serve` hands each request its Node socket as `c.env.incoming`, which is where `getConnInfo`
 * (and so clientIp's rate-limit key) reads the peer address. WebSocket upgrades on /ws go to the realtime
 * hub, which holds one LISTEN connection of its own.
 */
const env = parseEnv();
// The server's own address(es), refused for Custom AI and webhook URLs (validated by parseEnv).
setExtraBlocked(parseBlockedCidrs(env.OUTBOUND_BLOCKED_CIDRS) ?? []);
const port = Number(process.env.PORT ?? 3001);
await migrateWithLock(env.DATABASE_URL, { log: (m) => console.log(m) });
const handle = await createDb(env.DATABASE_URL);
// Dev/e2e only: a scripted chat model instead of the real providers (never in production; see devMockEnabled).
const aiModel = devMockEnabled(env) ? (await import("./ai/devMock.js")).devMockModel() : undefined;
if (aiModel) console.log("ai: JADE_AI_MOCK=1, chat uses the scripted test model (no provider calls)");
// Billing (Task 27): a hosted server without Razorpay says so once (names only, never values).
const billing = billingFor(env);
const warning = billingWarning(billing.config);
if (warning) console.warn(warning);
// The billing gate fails closed: a write that somehow runs outside a request still gets this server's rules.
setPlanDefault({ enforce: billing.config.configured });
const app = createApp({ db: handle.db, env, aiModel, billing });
const realtime = createRealtime({ db: handle.db, env, listen: handle.listen });
await realtime.start();

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`api listening on http://localhost:${info.port} (${env.NODE_ENV})`);
});
server.on("upgrade", realtime.handleUpgrade);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log("api: shutting down");
  await shutdownApi({ realtime, server, db: handle });
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
