import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";

/**
 * The MCP Server Card (Task 36): public, static metadata that lets a client or a registry find this server and how to
 * connect before it has a key. Format: the MCP Server Card extension (SEP-2127), v1 schema. No tools are listed (the
 * extension leaves them to tools/list), and nothing secret: the key is a header the person supplies.
 */
export const SERVER_CARD_SCHEMA = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

export function serverCard(origin: string, version = "1.0.0") {
  const o = origin.replace(/\/+$/, "");
  const host = new URL(o).hostname;
  return {
    $schema: SERVER_CARD_SCHEMA,
    name: `${host.split(".").reverse().join(".")}/jade`,
    version,
    title: "Jade",
    description: "Mission control for coding agents: task queue, claims with leases, project memory, checkpoints.",
    websiteUrl: `${o}/docs/agents`,
    remotes: [
      {
        type: "streamable-http",
        url: `${o}/mcp`,
        headers: [
          {
            name: "Authorization",
            description: "Bearer and a Jade agent key (jade_live_…), created in Settings → Agents & keys.",
            isRequired: true,
            isSecret: true,
            value: "Bearer {key}",
            variables: { key: { description: "A Jade agent key", isRequired: true, isSecret: true, placeholder: "jade_live_…" } },
          },
        ],
        supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
  };
}
