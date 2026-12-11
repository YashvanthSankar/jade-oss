import doc from "@/content/openapi.json";

/**
 * The REST API as OpenAPI 3.1. content/openapi.json is generated from the API's own route schemas
 * (`npm run openapi -w @jade/api`); apps/api/src/docs/openapi.test.ts fails if it is stale or misses a route.
 */
export const dynamic = "force-static";

export function GET() {
  return new Response(JSON.stringify(doc, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
