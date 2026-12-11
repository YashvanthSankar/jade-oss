import { afterAll, beforeAll, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { MASTER_KEY } from "../auth/auth.test-util.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { aiSettings, users, workspaces } from "../db/schema.js";
import { parseEnv } from "../env.js";
import { loadAiConfig, saveAiKey } from "./settings.js";

describePg("AI key storage (real postgres)", () => {
  const dbName = `ai_${Math.random().toString(36).slice(2, 10)}`;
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

  it("bytea columns round-trip: the stored key is ciphertext and decrypts back", async () => {
    const env = parseEnv({ DATABASE_URL: "x", WEB_ORIGIN: "https://a.example.com", AGENT_KEY_PEPPER: "p".repeat(32), JADE_MASTER_KEY: MASTER_KEY });
    const [ws] = await h.db.insert(workspaces).values({ name: "W" }).returning();
    const [u] = await h.db.insert(users).values({ name: "U", email: "u@example.com" }).returning();
    const apiKey = "sk-ant-pg-roundtrip-SECRET-1234";
    await saveAiKey(h.db, env, { workspaceId: ws!.id, userId: u!.id, provider: "anthropic", model: "claude-sonnet-5-5", apiKey });
    const [row] = await h.db.select().from(aiSettings).where(eq(aiSettings.workspaceId, ws!.id));
    expect(row!.keyCiphertext).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(row!.keyCiphertext).includes(Buffer.from(apiKey))).toBe(false);
    expect(Buffer.from(row!.keyIv)).toHaveLength(12);
    expect(await loadAiConfig(h.db, env, ws!.id)).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey });
    // a second save replaces the row (upsert) with a fresh IV
    await saveAiKey(h.db, env, { workspaceId: ws!.id, userId: u!.id, provider: "openai", model: "gpt-x", apiKey: `${apiKey}-2` });
    const [row2] = await h.db.select().from(aiSettings).where(eq(aiSettings.workspaceId, ws!.id));
    expect(Buffer.from(row2!.keyIv).equals(Buffer.from(row!.keyIv))).toBe(false);
    expect((await loadAiConfig(h.db, env, ws!.id))?.apiKey).toBe(`${apiKey}-2`);
  });
  it("migration 0004 adds the nullable base_url column; a Custom config round-trips it, others store null", async () => {
    const cols = await h.db.execute(sql`select is_nullable, data_type from information_schema.columns where table_name = 'ai_settings' and column_name = 'base_url'`);
    const rows = (cols as unknown as { rows?: unknown[] }).rows ?? (cols as unknown as unknown[]);
    expect(rows).toEqual([{ is_nullable: "YES", data_type: "text" }]);
    const env = parseEnv({ DATABASE_URL: "x", WEB_ORIGIN: "https://a.example.com", AGENT_KEY_PEPPER: "p".repeat(32), JADE_MASTER_KEY: MASTER_KEY });
    const [ws] = await h.db.insert(workspaces).values({ name: "C" }).returning();
    const [u] = await h.db.insert(users).values({ name: "C", email: "c@example.com" }).returning();
    const apiKey = "sk-custom-pg-roundtrip-SECRET-5678";
    await saveAiKey(h.db, env, { workspaceId: ws!.id, userId: u!.id, provider: "custom", model: "m/x", apiKey, baseUrl: "https://api.together.xyz/v1" });
    expect(await loadAiConfig(h.db, env, ws!.id)).toEqual({ provider: "custom", model: "m/x", apiKey, baseUrl: "https://api.together.xyz/v1" });
    await saveAiKey(h.db, env, { workspaceId: ws!.id, userId: u!.id, provider: "openrouter", model: "a/b", apiKey });
    const [row] = await h.db.select().from(aiSettings).where(eq(aiSettings.workspaceId, ws!.id));
    expect(row!.baseUrl).toBeNull();
  });
});
