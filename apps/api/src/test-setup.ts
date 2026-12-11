import { setPlanDefault } from "./billing/gate.js";

/**
 * Unit tests call the ops engine directly, outside any request: the billing gate fails closed without a plan context,
 * so tests start with the self-hosted rule (nothing enforced). Apps built in a test still run each request inside their
 * own context (app.ts); billing tests that need the missing-context error clear this.
 */
setPlanDefault({ enforce: false });
