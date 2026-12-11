/**
 * MCP discovery (Task 36), per the MCP Server Card extension (SEP-2127, Final; schema at
 * github.com/modelcontextprotocol/experimental-ext-server-card). A domain lists its MCP servers in an AI Catalog at
 * /.well-known/ai-catalog.json; each entry points at a Server Card, whose reserved place is <streamable-http-url>/server-card
 * (here /mcp/server-card, served by the API: apps/api/src/mcp/serverCard.ts). The card itself is built there.
 */
export const SERVER_CARD_TYPE = "application/mcp-server-card+json";

/** "jade.example.com" → "com.example.jade": the reverse-DNS namespace the catalog's identifier and the card's name use. */
export const reverseHost = (origin: string) => new URL(origin).hostname.split(".").reverse().join(".");

export function aiCatalog(origin: string) {
  const host = new URL(origin).hostname;
  return {
    specVersion: "1.0",
    entries: [{ identifier: `urn:air:${host}:mcp:jade`, type: SERVER_CARD_TYPE, url: `${origin.replace(/\/+$/, "")}/mcp/server-card` }],
  };
}
