import { afterAll, beforeAll, expect, it } from "vitest";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { users } from "../db/schema.js";
import { makeApp } from "./auth.test-util.js";

// Real Postgres: PGlite is single-connection, so it serializes setup calls and
// cannot show whether the advisory lock works.
describePg("setup race (real postgres)", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  beforeAll(async () => {
    t = await makeApp({ url: TEST_DATABASE_URL! });
  });
  afterAll(() => t.h.close());

  it("concurrent setup creates exactly one owner", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => t.setup({ email: `race${i}@example.com` })),
    );
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(5);
    expect(await t.h.db.select().from(users)).toHaveLength(1);
  });
});
