import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DbHandle, createDb } from "./client.js";
import { migrate } from "./migrate.js";
import { checkNotesMove, MOVE } from "./notesMigration.test-util.js";

/** Migration 0011 moves the agent notes that used to be appended to descriptions into task_notes (Task 24). PGlite here; real Postgres in notesMigration.pg.test.ts. */

let h: DbHandle;
beforeAll(async () => {
  h = await createDb({ pglite: true });
  await migrate(h);
});
afterAll(async () => {
  await h.close();
});

describe("moving appended notes to the timeline (migration 0011)", () => {
  it("is marked for a quiesced deploy and locks tasks first", () => {
    expect(MOVE.split("\n")).toContain("-- jade:quiesce");
    const firstStatement = MOVE.split("\n").find((l) => l.trim() && !l.startsWith("--"));
    expect(firstStatement).toBe('LOCK TABLE "tasks" IN EXCLUSIVE MODE;');
  });

  it("splits on the stamped headers, keeps the human part and a person's tail, backs up, survives a bad stamp, and is idempotent", async () => {
    await checkNotesMove(h);
  });
});
