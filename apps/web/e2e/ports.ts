/**
 * Where the e2e stacks listen. The defaults are the usual ones; a second checkout (a git worktree) running its own e2e
 * at the same time sets E2E_WEB_PORT, E2E_API_PORT, E2E_HOSTED_WEB_PORT, E2E_HOSTED_API_PORT, E2E_FAKE_RZP_PORT,
 * E2E_DB, E2E_HOSTED_DB and PG_PORT (its own Postgres cluster, scripts/dev-pg.sh) so the two never collide.
 */
const num = (name: string, fallback: number) => Number(process.env[name] || fallback);

export const E2E = {
  web: num("E2E_WEB_PORT", 3100),
  api: num("E2E_API_PORT", 3101),
  hostedWeb: num("E2E_HOSTED_WEB_PORT", 3110),
  hostedApi: num("E2E_HOSTED_API_PORT", 3111),
  fakeRazorpay: num("E2E_FAKE_RZP_PORT", 3112),
  pgPort: num("PG_PORT", 54320),
  db: process.env.E2E_DB || "jade_e2e",
  hostedDb: process.env.E2E_HOSTED_DB || "jade_e2e_hosted",
};

/** A database of the e2e stacks, for the few specs that age rows the way real time would. */
export const dbUrl = (name: string) => `postgres://postgres@127.0.0.1:${E2E.pgPort}/${name}`;
