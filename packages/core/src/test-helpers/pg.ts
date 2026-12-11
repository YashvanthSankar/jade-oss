import { describe } from "vitest";

/** Connection string for pg-tagged tests; undefined when no Postgres is available. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Like `describe`, but skips cleanly when TEST_DATABASE_URL is unset. */
export const describePg = describe.skipIf(!TEST_DATABASE_URL);
