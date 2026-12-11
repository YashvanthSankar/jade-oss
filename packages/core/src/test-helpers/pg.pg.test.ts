import postgres from "postgres";
import { expect, it } from "vitest";
import { describePg, TEST_DATABASE_URL } from "./pg.js";

describePg("test Postgres", () => {
  it("answers SELECT 1", async () => {
    const sql = postgres(TEST_DATABASE_URL as string);
    try {
      const rows = await sql`select 1 as one`;
      expect(rows[0]?.one).toBe(1);
    } finally {
      await sql.end();
    }
  });
});
