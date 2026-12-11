import { afterAll, beforeAll, it } from "vitest";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "./client.js";
import { migrate } from "./migrate.js";
import { checkNotesMove } from "./notesMigration.test-util.js";

/** Migration 0011 on real Postgres 17 (postgres-js), with the same seeded data as the PGlite test. */
describePg("moving appended notes to the timeline (real postgres)", () => {
  const dbName = `notes_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let h: DbHandle;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    h = await createDb(url.toString());
    await migrate(h);
  });
  afterAll(async () => {
    await h?.close();
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  it("splits, keeps the person's tail, backs up, survives a bad stamp, and is idempotent", async () => {
    await checkNotesMove(h);
  });
});
