import { describe, expect, it } from "vitest";
import { CONNECT_NEXT_KEY, rememberConnect, safeConnectNext, takeConnectNext } from "./connect";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};

describe("returning to /connect after sign-in (Task 35)", () => {
  it("accepts only a /connect address", () => {
    expect(safeConnectNext("/connect?code=BCDF-GHJK")).toBe("/connect?code=BCDF-GHJK");
    expect(safeConnectNext("/connect")).toBe("/connect");
    for (const bad of ["//evil.example", "https://evil.example/connect", "/connect?code=x&next=//e", "/now", "/connect/../settings", null, ""]) expect(safeConnectNext(bad)).toBeNull();
  });

  it("remembers once, for 10 minutes", () => {
    const s = mem();
    rememberConnect("/connect?code=BCDF-GHJK", s);
    rememberConnect("https://evil.example", s);
    expect(takeConnectNext(s)).toBe("/connect?code=BCDF-GHJK");
    expect(takeConnectNext(s)).toBeNull();
    rememberConnect("/connect?code=BCDF-GHJK", s);
    expect(takeConnectNext(s, Date.now() + 11 * 60_000)).toBeNull();
    s.m.set(CONNECT_NEXT_KEY, "not json");
    expect(takeConnectNext(s)).toBeNull();
  });
});
