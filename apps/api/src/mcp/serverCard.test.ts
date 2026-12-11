import { describe, expect, it } from "vitest";
import type { AppDeps } from "../auth/types.js";
import { mcpRoutes } from "./server.js";
import { SERVER_CARD_SCHEMA, serverCard } from "./serverCard.js";

// Task 36: the MCP Server Card (SEP-2127) at /mcp/server-card: public, cacheable, nothing secret.
describe("the MCP Server Card", () => {
  const app = mcpRoutes({ env: { WEB_ORIGIN: "https://jade.example.com" } } as unknown as AppDeps);

  it("describes the streamable HTTP endpoint and its Bearer header, in the v1 card format", () => {
    const card = serverCard("https://jade.example.com/");
    expect(card.$schema).toBe(SERVER_CARD_SCHEMA);
    expect(card.name).toBe("com.example.jade/jade");
    expect(card.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(card.description.length).toBeLessThanOrEqual(100);
    expect(card.remotes[0]).toMatchObject({ type: "streamable-http", url: "https://jade.example.com/mcp" });
    expect(card.remotes[0]!.headers[0]).toMatchObject({ name: "Authorization", isRequired: true, isSecret: true });
    expect(card.remotes[0]!.supportedProtocolVersions.length).toBeGreaterThan(0);
    expect(JSON.stringify(card)).not.toMatch(/jade_live_[A-Za-z0-9]{8,}/);
  });

  it("is served without a key, with open CORS, caching and an ETag", async () => {
    const res = await app.request("/server-card");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/mcp-server-card+json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    const etag = res.headers.get("etag")!;
    expect((await res.json()).remotes[0].url).toBe("https://jade.example.com/mcp");
    expect((await app.request("/server-card", { headers: { "if-none-match": etag } })).status).toBe(304);
  });
});
