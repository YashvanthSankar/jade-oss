import { describe, expect, it } from "vitest";
import { devMockEnabled } from "./ai/providers.js";
import { parseEnv } from "./env.js";
import { LEGACY_PREFIXES, withLegacyEnv } from "./envCompat.js";

const KEY_A = Buffer.alloc(32, 1).toString("base64");
const KEY_B = Buffer.alloc(32, 2).toString("base64");
const base = { DATABASE_URL: "x", WEB_ORIGIN: "https://a.example.com", AGENT_KEY_PEPPER: "p".repeat(32) };

// Ruling 51: the code reads JADE_*; a server .env that still has the names from before a rename keeps working.
describe("environment names from before the rename", () => {
  it("knows the old `STEWARD_` prefix", () => {
    expect(LEGACY_PREFIXES).toContain("STEWARD_"); // rebrand:keep
  });
  for (const old of LEGACY_PREFIXES) {
    it(`fills each JADE_X from ${old}X when JADE_X is unset`, () => {
      expect(withLegacyEnv({ [`${old}MASTER_KEY`]: "m", [`${old}AI_MOCK`]: "1", OTHER: "o" })).toEqual({
        [`${old}MASTER_KEY`]: "m",
        [`${old}AI_MOCK`]: "1",
        OTHER: "o",
        JADE_MASTER_KEY: "m",
        JADE_AI_MOCK: "1",
      });
    });
    it(`prefers JADE_X over ${old}X, and doesn't change its input`, () => {
      const src = { JADE_HOST: "new.example.com", [`${old}HOST`]: "old.example.com" };
      expect(withLegacyEnv(src).JADE_HOST).toBe("new.example.com");
      expect(src).toEqual({ JADE_HOST: "new.example.com", [`${old}HOST`]: "old.example.com" });
      expect(withLegacyEnv({ JADE_HOST: "", [`${old}HOST`]: "old" }).JADE_HOST).toBe("");
    });
    it(`parseEnv accepts ${old}MASTER_KEY, and the new name wins`, () => {
      expect(parseEnv({ ...base, [`${old}MASTER_KEY`]: KEY_A }).JADE_MASTER_KEY).toBe(KEY_A);
      expect(parseEnv({ ...base, JADE_MASTER_KEY: KEY_B, [`${old}MASTER_KEY`]: KEY_A }).JADE_MASTER_KEY).toBe(KEY_B);
    });
    it(`the dev model switch reads ${old}AI_MOCK too (and stays off in production)`, () => {
      expect(devMockEnabled({ NODE_ENV: "test" }, { [`${old}AI_MOCK`]: "1" })).toBe(true);
      expect(devMockEnabled({ NODE_ENV: "production" }, { [`${old}AI_MOCK`]: "1" })).toBe(false);
    });
  }
  it("requires the master key under some name", () => {
    expect(() => parseEnv(base)).toThrow(/JADE_MASTER_KEY/);
    expect(devMockEnabled({ NODE_ENV: "test" }, { JADE_AI_MOCK: "1" })).toBe(true);
    expect(devMockEnabled({ NODE_ENV: "test" }, {})).toBe(false);
  });
});
