import { afterAll, beforeAll, it } from "vitest";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "./client.js";
import { migrate } from "./migrate.js";
import { checkCascades, checkTaskNumbering } from "./db.test-util.js";

describePg("db (real postgres)", () => {
  let h: DbHandle;
  beforeAll(async () => {
    h = await createDb(TEST_DATABASE_URL!);
    await migrate(h);
  });
  afterAll(() => h.close());

  it("numbers tasks per project, race-safe", async () => {
    await checkTaskNumbering(h.db);
  });

  it("cascades and constraints hold", async () => {
    await checkCascades(h.db);
  });

  it("migrate is idempotent", async () => {
    await migrate(h);
  });
});
