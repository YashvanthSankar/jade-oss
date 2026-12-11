import { aiCatalog } from "@/lib/site/discovery";
import { publicOrigin } from "@/lib/docs/origin";

/**
 * /.well-known/ai-catalog.json (Task 36): domain-level discovery of this server's MCP server, as the MCP Server Card
 * extension (SEP-2127) describes it. The one entry points at the card, which the API serves at /mcp/server-card.
 */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return new Response(JSON.stringify(aiCatalog(publicOrigin(req)), null, 2), {
    headers: {
      "content-type": "application/ai-catalog+json",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET",
      "cache-control": "public, max-age=3600",
    },
  });
}
